import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createLogger } from "../shared/log.js";
import { resolveHome } from "../shared/paths.js";
import { AgentService } from "./agent-service.js";
import { HostManager } from "./host-manager.js";
import { startApiServer, type ApiServerHandle } from "./http-api.js";
import { ensureDefaultProfile, isProfileInitialized } from "./profile.js";
import { ServiceInstance } from "./service-instance.js";
import { SessionMetaStore } from "./session-meta.js";
import { WorkspaceStore } from "./workspace-store.js";

export interface RunServiceOptions {
  home?: string;
  print?: boolean;
}

function parseServiceArgs(argv: string[]): { home?: string } {
  let home: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--home") {
      const value = argv[index + 1];
      if (!value) throw new Error("--home 需要参数");
      home = value;
      index += 1;
    } else if (arg === "-h" || arg === "--help") {
      console.log("hibo service entry: node dist/service/main.js [--home <dir>]");
      process.exit(0);
    } else {
      throw new Error(`未知参数: ${arg}`);
    }
  }
  return { home };
}

export async function runService(options: RunServiceOptions = {}): Promise<void> {
  const home = resolveHome(options.home);
  const createdDefaultProfile = !isProfileInitialized(home);
  const paths = ensureDefaultProfile(home);
  const logger = createLogger(paths.appLogFile);
  if (createdDefaultProfile) {
    logger.info("profile missing: created default DeepSeek model config");
  }
  const instance = await ServiceInstance.acquire(paths, logger);
  const hostManager = new HostManager(paths, logger);
  let api: ApiServerHandle | null = null;
  let hostStarted = false;

  let requestShutdown: (() => void) | null = null;
  const shutdownRequested = new Promise<void>((resolve) => {
    requestShutdown = resolve;
  });
  const onSignal = (): void => {
    requestShutdown?.();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  if (process.platform === "win32") process.on("SIGBREAK", onSignal);

  try {
    logger.info(`service starting: home=${paths.home}`);
    await hostManager.start();
    hostStarted = true;
    const workspaceStore = new WorkspaceStore(paths, logger);
    const store = new SessionMetaStore(paths, logger, workspaceStore);
    const agentService = new AgentService({
      paths,
      store,
      workspaceStore,
      hostManager,
      logger,
    });
    api = await startApiServer({
      token: instance.token,
      agentService,
      hostManager,
      logger,
      requestShutdown: () => requestShutdown?.(),
    });
    instance.writeDiscovery(api.port);
    logger.info(`service ready: port=${api.port}`);
    if (options.print) {
      console.log(`hi-agent-plus 本地服务已启动: http://127.0.0.1:${api.port}`);
      console.log(`home: ${paths.home}`);
    }
    await shutdownRequested;
    logger.info("service shutdown requested");
    await api.close();
    api = null;
    await hostManager.stop();
    hostStarted = false;
    await instance.cleanup();
    logger.info("service stopped");
  } catch (error) {
    logger.error(`service failed: ${error instanceof Error ? error.message : String(error)}`);
    if (api) {
      try {
        await api.close();
      } catch {
        // Ignore close failure during cleanup.
      }
    }
    if (hostStarted) {
      try {
        await hostManager.stop();
      } catch {
        // Ignore stop failure during cleanup.
      }
    }
    await instance.cleanup();
    throw error;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    if (process.platform === "win32") process.off("SIGBREAK", onSignal);
  }
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fs.realpathSync(path.resolve(entry)) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(entry) === fileURLToPath(import.meta.url);
  }
}

if (isDirectRun()) {
  Promise.resolve()
    .then(() => parseServiceArgs(process.argv.slice(2)))
    .then((args) => runService({ home: args.home, print: true }))
    .catch((error: unknown) => {
      console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    });
}
