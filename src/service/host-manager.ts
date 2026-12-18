import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { AgentClient, resolveHostBinary } from "hibo";
import { AppError } from "../shared/errors.js";
import type { Logger } from "../shared/log.js";
import { samePath, type HipsPaths } from "../shared/paths.js";

interface HiboDiscovery {
  version?: string;
  protocol?: number;
  pid: number;
  port: number;
  token: string;
  home: string;
  workspace?: string;
  started_at?: string;
}

export interface HostManagerOptions {
  startTimeoutMs?: number;
  stopTimeoutMs?: number;
  pollMs?: number;
  probeTimeoutMs?: number;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseDiscovery(text: string): HiboDiscovery | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  if (
    typeof item.port !== "number" ||
    !Number.isInteger(item.port) ||
    item.port < 1 ||
    item.port > 65535 ||
    typeof item.token !== "string" ||
    item.token.length === 0 ||
    typeof item.pid !== "number" ||
    !Number.isInteger(item.pid) ||
    item.pid <= 0 ||
    typeof item.home !== "string"
  ) {
    return null;
  }
  return {
    version: typeof item.version === "string" ? item.version : undefined,
    protocol: typeof item.protocol === "number" ? item.protocol : undefined,
    pid: item.pid,
    port: item.port,
    token: item.token,
    home: item.home,
    workspace: typeof item.workspace === "string" ? item.workspace : undefined,
    started_at: typeof item.started_at === "string" ? item.started_at : undefined,
  };
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (exited: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off("exit", onExit);
      child.off("error", onExit);
      resolve(exited);
    };
    const onExit = (): void => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once("exit", onExit);
    child.once("error", onExit);
  });
}

export class HostManager {
  private child: ChildProcess | null = null;
  private client: AgentClient | null = null;
  private generation: AbortController | null = null;
  private state: "stopped" | "starting" | "running" | "stopping" = "stopped";
  private queue: Promise<unknown> = Promise.resolve();
  private recentStderr: string[] = [];
  private readonly startTimeoutMs: number;
  private readonly stopTimeoutMs: number;
  private readonly pollMs: number;
  private readonly probeTimeoutMs: number;

  constructor(
    private readonly paths: HipsPaths,
    private readonly logger: Logger,
    options: HostManagerOptions = {},
  ) {
    this.startTimeoutMs = options.startTimeoutMs ?? 15_000;
    this.stopTimeoutMs = options.stopTimeoutMs ?? 5_000;
    this.pollMs = options.pollMs ?? 100;
    this.probeTimeoutMs = options.probeTimeoutMs ?? 1_000;
  }

  start(): Promise<void> {
    return this.enqueue(() => this.startInternal());
  }

  stop(): Promise<void> {
    return this.enqueue(() => this.stopInternal());
  }

  restart(): Promise<void> {
    return this.enqueue(async () => {
      await this.stopInternal();
      await this.startInternal();
    });
  }

  currentClient(): AgentClient {
    if (!this.client) throw AppError.hostUnavailable("hibo Host 未运行");
    return this.client;
  }

  connection(): { baseUrl: string; token: string; signal: AbortSignal } {
    const client = this.currentClient();
    return {
      baseUrl: client.baseUrl,
      token: client.token,
      signal: this.generationSignal(),
    };
  }

  generationSignal(): AbortSignal {
    if (this.generation) return this.generation.signal;
    const aborted = new AbortController();
    aborted.abort();
    return aborted.signal;
  }

  isRunning(): boolean {
    return this.client !== null;
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async startInternal(): Promise<void> {
    if (this.state === "running" && this.client) return;
    this.state = "starting";
    this.ensureDirs();
    this.logger.info(`host starting: home=${this.paths.home} workspace=${this.paths.workspaceDir}`);
    try {
      await this.cleanupExistingHost();
      await this.spawnAndWait();
    } catch (error) {
      this.state = "stopped";
      throw error;
    }
  }

  private ensureDirs(): void {
    for (const dir of [this.paths.workspaceDir, this.paths.runDir, this.paths.logsDir]) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
  }

  private readDiscovery(): HiboDiscovery | null {
    let text: string;
    try {
      text = fs.readFileSync(this.paths.hiboApiFile, "utf8");
    } catch {
      return null;
    }
    return parseDiscovery(text);
  }

  private async probe(port: number, token: string): Promise<boolean> {
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      const health = await fetch(`${baseUrl}/health`, {
        signal: AbortSignal.timeout(this.probeTimeoutMs),
      });
      if (!health.ok) return false;
      await health.arrayBuffer();
      const info = await fetch(`${baseUrl}/v1/info`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(this.probeTimeoutMs),
      });
      if (!info.ok) return false;
      await info.arrayBuffer();
      return true;
    } catch {
      return false;
    }
  }

  private async cleanupExistingHost(): Promise<void> {
    const discovery = this.readDiscovery();
    if (!fs.existsSync(this.paths.hiboApiFile)) return;
    if (!discovery) {
      this.logger.warn(`removing unreadable hibo discovery: ${this.paths.hiboApiFile}`);
      this.removeFile(this.paths.hiboApiFile);
      return;
    }
    const alive = await this.probe(discovery.port, discovery.token);
    if (!alive) {
      this.logger.info(`removing stale hibo discovery (pid ${discovery.pid})`);
      this.removeFile(this.paths.hiboApiFile);
      return;
    }
    if (!samePath(discovery.home, this.paths.home)) {
      throw AppError.hostUnavailable(
        `发现文件属于其他 home，拒绝处理: ${this.paths.hiboApiFile}`,
      );
    }
    this.logger.warn(`existing hibo host is alive (pid ${discovery.pid}); stopping it`);
    await this.terminatePid(discovery.pid);
    this.removeFile(this.paths.hiboApiFile);
  }

  private async terminatePid(pid: number): Promise<void> {
    try {
      process.kill(pid, "SIGTERM");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
      throw AppError.hostUnavailable(
        `无法停止已运行的 hibo Host (pid ${pid}): ${(error as Error).message}`,
      );
    }
    if (await this.waitForPidExit(pid, this.stopTimeoutMs)) return;
    try {
      process.kill(pid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
    }
    if (!(await this.waitForPidExit(pid, 2_000))) {
      throw AppError.hostUnavailable(`无法停止已运行的 hibo Host (pid ${pid})`);
    }
  }

  private async waitForPidExit(pid: number, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!isPidAlive(pid)) return true;
      await delay(this.pollMs);
    }
    return !isPidAlive(pid);
  }

  private async spawnAndWait(): Promise<void> {
    const binary = resolveHostBinary();
    this.recentStderr = [];
    let spawnError: Error | null = null;
    const child = spawn(
      binary,
      ["--home", this.paths.home, "--workspace", this.paths.workspaceDir],
      {
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true,
        env: { ...process.env, HIPS_HOME: this.paths.home },
      },
    );
    this.child = child;

    if (child.stderr) {
      child.stderr.setEncoding("utf8");
      let buffer = "";
      child.stderr.on("data", (chunk: string) => {
        buffer += chunk;
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";
        for (const line of lines) this.recordHostLine(line);
      });
      child.stderr.on("end", () => {
        if (buffer.trim()) this.recordHostLine(buffer);
      });
    }
    child.on("error", (error) => {
      spawnError = error;
      this.logger.error(`hibo spawn error: ${error.message}`);
    });
    child.once("exit", (code, signal) => {
      this.onChildExit(child, code, signal);
    });

    const deadline = Date.now() + this.startTimeoutMs;
    let lastError = "";
    while (Date.now() < deadline) {
      if (spawnError) break;
      if (child.exitCode !== null || child.signalCode !== null) break;
      const discovery = this.readDiscovery();
      if (discovery && samePath(discovery.home, this.paths.home)) {
        try {
          const candidate = await AgentClient.connect({
            baseUrl: `http://127.0.0.1:${discovery.port}`,
            token: discovery.token,
          });
          const info = await withTimeout(candidate.info(), this.probeTimeoutMs);
          if (child.exitCode !== null || this.child !== child) break;
          this.client = candidate;
          this.generation = new AbortController();
          this.state = "running";
          this.logger.info(
            `host ready: pid=${child.pid ?? "?"} port=${discovery.port} model=${String(info.model ?? "unknown")}`,
          );
          return;
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
        }
      }
      await delay(this.pollMs);
    }

    const code = child.exitCode;
    const signal = child.signalCode;
    const detail = [
      lastError,
      spawnError ? (spawnError as Error).message : "",
      code !== null ? `exit_code=${code}` : "",
      signal ? `signal=${signal}` : "",
      this.stderrTail(),
    ]
      .filter(Boolean)
      .join("; ");
    await this.cleanupFailedStart(child);
    throw AppError.hostUnavailable(`hibo Host 启动失败${detail ? `: ${detail}` : ""}`);
  }

  private async cleanupFailedStart(child: ChildProcess): Promise<void> {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill();
      } catch {
        // Ignore kill error.
      }
      if (!(await waitForExit(child, this.stopTimeoutMs))) {
        try {
          child.kill("SIGKILL");
        } catch {
          // Ignore kill error.
        }
        await waitForExit(child, 2_000);
      }
    }
    if (this.child === child) this.child = null;
    this.client = null;
    this.abortGeneration();
    this.state = "stopped";
    const discovery = this.readDiscovery();
    if (!discovery || discovery.pid === child.pid || !(await this.probe(discovery.port, discovery.token))) {
      this.removeFile(this.paths.hiboApiFile);
    }
  }

  private recordHostLine(raw: string): void {
    const line = raw.trim();
    if (!line) return;
    this.recentStderr.push(line);
    if (this.recentStderr.length > 20) this.recentStderr.shift();
    this.logger.info(`[hibo] ${line}`);
  }

  private stderrTail(): string {
    return this.recentStderr.length > 0 ? this.recentStderr.join(" | ") : "";
  }

  private onChildExit(
    child: ChildProcess,
    code: number | null,
    signal: NodeJS.Signals | null,
  ): void {
    if (this.child !== child) return;
    this.child = null;
    this.client = null;
    const previous = this.state;
    this.state = "stopped";
    this.abortGeneration();
    const detail = `code=${code ?? "null"} signal=${signal ?? "null"}`;
    if (previous === "stopping") {
      this.logger.info(`host stopped: ${detail}`);
    } else if (previous === "starting") {
      this.logger.warn(`host exited during startup: ${detail}`);
    } else {
      this.logger.error(`host exited unexpectedly: ${detail}`);
    }
    this.removeDiscoveryForPid(child.pid);
  }

  private removeDiscoveryForPid(pid: number | undefined): void {
    const discovery = this.readDiscovery();
    if (!discovery) return;
    if (pid !== undefined && discovery.pid === pid) {
      this.removeFile(this.paths.hiboApiFile);
    }
  }

  private async stopInternal(): Promise<void> {
    if (this.state === "stopped" && !this.child) {
      this.abortGeneration();
      return;
    }
    const child = this.child;
    this.state = "stopping";
    this.abortGeneration();
    let exited = true;
    if (child) {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill();
        } catch {
          // Ignore kill error.
        }
        exited = await waitForExit(child, this.stopTimeoutMs);
        if (!exited) {
          try {
            child.kill("SIGKILL");
          } catch {
            // Ignore kill error.
          }
          exited = await waitForExit(child, 2_000);
        }
      }
      if (exited) {
        if (this.child === child) this.child = null;
      } else {
        this.logger.error("host did not exit after termination");
      }
    }
    this.client = null;
    this.state = "stopped";
    if (exited) {
      this.removeFile(this.paths.hiboApiFile);
    } else {
      this.removeDiscoveryForPid(child?.pid);
    }
  }

  private abortGeneration(): void {
    if (this.generation) {
      this.generation.abort();
      this.generation = null;
    }
  }

  private removeFile(filePath: string): void {
    try {
      fs.unlinkSync(filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.logger.warn(`remove file failed: ${filePath}: ${(error as Error).message}`);
      }
    }
  }
}
