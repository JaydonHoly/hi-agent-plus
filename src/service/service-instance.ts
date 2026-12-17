import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import type { Logger } from "../shared/log.js";
import { writeFileAtomic } from "../shared/fs.js";
import { SERVICE_PROTOCOL, SERVICE_VERSION, type ServiceDiscovery } from "../shared/protocol.js";
import type { HipsPaths } from "../shared/paths.js";

interface LockRecord {
  pid: number;
  token: string;
  startedAt: string;
}

function readJsonObject(filePath: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!value || typeof value !== "object") return null;
    return value as Record<string, unknown>;
  } catch {
    return null;
  }
}

function readLock(filePath: string): LockRecord | null {
  const value = readJsonObject(filePath);
  if (
    !value ||
    typeof value.pid !== "number" ||
    !Number.isInteger(value.pid) ||
    value.pid <= 0 ||
    typeof value.token !== "string" ||
    !value.token ||
    typeof value.startedAt !== "string"
  ) {
    return null;
  }
  return { pid: value.pid, token: value.token, startedAt: value.startedAt };
}

function singletonChannelName(home: string): string {
  let canonical = home;
  try {
    canonical = fs.realpathSync.native(home);
  } catch {
    // Fall back to the resolved path when the home does not exist yet.
  }
  const normalized = process.platform === "win32" ? canonical.toLowerCase() : canonical;
  const digest = createHash("sha256").update(normalized).digest("hex").slice(0, 32);
  if (process.platform === "win32") return `\\\\.\\pipe\\hips-service-${digest}`;
  return `\0hips-service-${digest}`;
}

async function bindSingletonChannel(home: string, logger: Logger): Promise<net.Server> {
  const name = singletonChannelName(home);
  const server = net.createServer((socket) => {
    socket.destroy();
  });
  await new Promise<void>((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException): void => {
      server.off("listening", onListening);
      if (error.code === "EADDRINUSE") {
        reject(new Error(`本地服务已在运行 (home ${home})`));
      } else {
        reject(new Error(`无法创建本地服务单实例通道: ${error.message}`));
      }
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(name);
  });
  server.on("error", (error) => {
    logger.error(`service singleton channel error: ${error.message}`);
  });
  return server;
}

export class ServiceInstance {
  readonly token: string;
  private readonly startedAt: string;
  private released = false;

  private constructor(
    private readonly paths: HipsPaths,
    private readonly logger: Logger,
    private readonly channel: net.Server,
    token: string,
    startedAt: string,
  ) {
    this.token = token;
    this.startedAt = startedAt;
  }

  static async acquire(paths: HipsPaths, logger: Logger): Promise<ServiceInstance> {
    fs.mkdirSync(paths.runDir, { recursive: true, mode: 0o700 });
    const channel = await bindSingletonChannel(paths.home, logger);
    const token = randomBytes(32).toString("hex");
    const startedAt = new Date().toISOString();
    const record: LockRecord = { pid: process.pid, token, startedAt };
    const instance = new ServiceInstance(paths, logger, channel, token, startedAt);
    try {
      writeFileAtomic(paths.serviceLockFile, `${JSON.stringify(record)}\n`, 0o600);
      instance.removeStaleDiscovery();
      return instance;
    } catch (error) {
      await instance.cleanup();
      throw error;
    }
  }

  writeDiscovery(port: number): ServiceDiscovery {
    const discovery: ServiceDiscovery = {
      version: SERVICE_VERSION,
      protocol: SERVICE_PROTOCOL,
      pid: process.pid,
      port,
      token: this.token,
      home: this.paths.home,
      startedAt: this.startedAt,
    };
    writeFileAtomic(this.paths.serviceFile, `${JSON.stringify(discovery, null, 2)}\n`, 0o600);
    return discovery;
  }

  async cleanup(): Promise<void> {
    if (this.released) return;
    this.released = true;
    const discovery = readJsonObject(this.paths.serviceFile);
    if (discovery && discovery.token === this.token) {
      try {
        fs.unlinkSync(this.paths.serviceFile);
      } catch {
        // Ignore cleanup failure.
      }
    }
    const lock = readLock(this.paths.serviceLockFile);
    if (lock && lock.token === this.token) {
      try {
        fs.unlinkSync(this.paths.serviceLockFile);
      } catch {
        // Ignore cleanup failure.
      }
    }
    await new Promise<void>((resolve) => {
      this.channel.close(() => resolve());
    });
  }

  private removeStaleDiscovery(): void {
    try {
      fs.unlinkSync(this.paths.serviceFile);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.logger.warn(`remove stale service discovery failed: ${(error as Error).message}`);
      }
    }
  }
}
