import { spawn } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { hipsPaths, samePath, type HipsPaths } from "../shared/paths.js";
import {
  checkServicePort,
  readServicePort,
  servicePortErrorMessage,
} from "../shared/service-port.js";
import { readSseEvents } from "../shared/sse.js";
import type {
  CancelResponse,
  CreateSessionRequest,
  CreateWorkspaceRequest,
  ErrorEnvelope,
  EventBatch,
  MessageReceipt,
  ResumeResponse,
  ServiceDiscovery,
  ServiceInfo,
  SessionDetail,
  SessionEnvelope,
  SessionListEnvelope,
  StopResponse,
  SubmitMessageRequest,
  TurnEvent,
  UpdateSessionRequest,
  UpdateWorkspaceRequest,
  WorkspaceEnvelope,
  WorkspaceListEnvelope,
} from "../shared/protocol.js";

export class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode = 1,
  ) {
    super(message);
    this.name = "CliError";
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}



function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function parseDiscovery(text: string): ServiceDiscovery | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  if (
    typeof item.version !== "string" ||
    typeof item.protocol !== "number" ||
    typeof item.pid !== "number" ||
    !Number.isInteger(item.pid) ||
    item.pid <= 0 ||
    typeof item.port !== "number" ||
    !Number.isInteger(item.port) ||
    item.port < 1 ||
    item.port > 65535 ||
    typeof item.token !== "string" ||
    !item.token ||
    typeof item.home !== "string" ||
    typeof item.startedAt !== "string"
  ) {
    return null;
  }
  return {
    version: item.version,
    protocol: item.protocol,
    pid: item.pid,
    port: item.port,
    token: item.token,
    home: item.home,
    startedAt: item.startedAt,
  };
}

function readDiscoveryFile(paths: HipsPaths): ServiceDiscovery | null {
  try {
    return parseDiscovery(fs.readFileSync(paths.serviceFile, "utf8"));
  } catch {
    return null;
  }
}

async function validateService(discovery: ServiceDiscovery, home: string): Promise<ServiceInfo | null> {
  const baseUrl = `http://127.0.0.1:${discovery.port}`;
  try {
    const health = await fetch(`${baseUrl}/health`, {
      signal: AbortSignal.timeout(1_500),
    });
    if (!health.ok) return null;
    await health.arrayBuffer();
    const info = await fetch(`${baseUrl}/v2/info`, {
      headers: { Authorization: `Bearer ${discovery.token}` },
      signal: AbortSignal.timeout(1_500),
    });
    if (!info.ok) return null;
    const parsed = (await info.json()) as Partial<ServiceInfo> | null;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.home !== "string" ||
      !samePath(parsed.home, home) ||
      typeof parsed.version !== "string"
    ) {
      return null;
    }
    return parsed as ServiceInfo;
  } catch {
    return null;
  }
}

async function discoverService(
  home: string,
  paths: HipsPaths,
): Promise<{ discovery: ServiceDiscovery; info: ServiceInfo } | null> {
  const discovery = readDiscoveryFile(paths);
  if (!discovery) return null;
  const info = await validateService(discovery, home);
  if (!info) return null;
  return { discovery, info };
}

function hasLiveServiceLock(paths: HipsPaths): boolean {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(paths.serviceLockFile, "utf8"));
    if (!value || typeof value !== "object") return false;
    const pid = (value as Record<string, unknown>).pid;
    return typeof pid === "number" && Number.isInteger(pid) && pid > 0 && isPidAlive(pid);
  } catch {
    return false;
  }
}

export async function findRunningService(home: string): Promise<LocalServiceClient | null> {
  const found = await discoverService(home, hipsPaths(home));
  return found ? new LocalServiceClient(found.discovery, found.info) : null;
}

export async function waitForStartingService(
  home: string,
  timeoutMs = 20_000,
): Promise<LocalServiceClient | null> {
  const paths = hipsPaths(home);
  if (!hasLiveServiceLock(paths)) return null;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = await discoverService(home, paths);
    if (found) return new LocalServiceClient(found.discovery, found.info);
    if (!hasLiveServiceLock(paths)) return null;
    await delay(150);
  }
  throw new CliError(`本地服务正在启动，等待就绪超时。查看日志: ${paths.appLogFile}`);
}

export async function ensureService(home: string): Promise<LocalServiceClient> {
  const paths = hipsPaths(home);
  const existing = await findRunningService(home);
  if (existing) return existing;
  const starting = await waitForStartingService(home);
  if (starting) return starting;

  const preferredPort = readServicePort(paths);
  if (preferredPort !== null) {
    const check = await checkServicePort(preferredPort);
    if (!check.ok) {
      throw new CliError(servicePortErrorMessage(preferredPort, check.code));
    }
  }

  const serviceMain = fileURLToPath(new URL("../service/main.js", import.meta.url));
  const spawnState: { error: Error | null } = { error: null };
  const child = spawn(process.execPath, [serviceMain, "--home", home], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: { ...process.env, HIPS_HOME: home },
  });
  child.on("error", (error) => {
    spawnState.error = error;
  });
  child.unref();

  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (spawnState.error) throw new CliError(`无法启动本地服务: ${spawnState.error.message}`);
    const next = await discoverService(home, paths);
    if (next) return new LocalServiceClient(next.discovery, next.info);
    if ((child.exitCode !== null || child.signalCode !== null) && !hasLiveServiceLock(paths)) {
      throw new CliError(`本地服务启动失败。查看日志: ${paths.appLogFile}`);
    }
    await delay(150);
  }
  throw new CliError(`等待本地服务启动超时。查看日志: ${paths.appLogFile}`);
}

export class LocalServiceClient {
  constructor(
    readonly discovery: ServiceDiscovery,
    readonly info: ServiceInfo,
  ) {}

  get baseUrl(): string {
    return `http://127.0.0.1:${this.discovery.port}`;
  }

  private async request<T>(
    method: string,
    route: string,
    options: { body?: unknown; timeoutMs?: number } = {},
  ): Promise<T> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.discovery.token}`,
    };
    let payload: string | undefined;
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(options.body);
    }
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${route}`, {
        method,
        headers,
        body: payload,
        signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
      });
    } catch (error) {
      throw new CliError(`无法连接本地服务: ${(error as Error).message}`);
    }
    if (response.status === 204) {
      await response.arrayBuffer();
      return undefined as T;
    }
    const text = await response.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }
    if (!response.ok) {
      const envelope = parsed as Partial<ErrorEnvelope> | null;
      const error = envelope?.error;
      throw new CliError(
        `${response.status} ${error?.code ?? "http_error"}: ${error?.message ?? response.statusText}`,
      );
    }
    return parsed as T;
  }

  getInfo(): Promise<ServiceInfo> {
    return this.request<ServiceInfo>("GET", "/v2/info");
  }

  listSessions(): Promise<SessionListEnvelope> {
    return this.request<SessionListEnvelope>("GET", "/v2/sessions");
  }

  createSession(input: CreateSessionRequest): Promise<SessionEnvelope> {
    return this.request<SessionEnvelope>("POST", "/v2/sessions", { body: input });
  }

  getSession(id: string): Promise<SessionDetail> {
    return this.request<SessionDetail>("GET", `/v2/sessions/${encodeURIComponent(id)}`);
  }

  updateSession(id: string, input: UpdateSessionRequest): Promise<SessionEnvelope> {
    return this.request<SessionEnvelope>("PATCH", `/v2/sessions/${encodeURIComponent(id)}`, {
      body: input,
    });
  }

  listWorkspaces(): Promise<WorkspaceListEnvelope> {
    return this.request<WorkspaceListEnvelope>("GET", "/v2/workspaces");
  }

  createWorkspace(input: CreateWorkspaceRequest): Promise<WorkspaceEnvelope> {
    return this.request<WorkspaceEnvelope>("POST", "/v2/workspaces", { body: input });
  }

  updateWorkspace(id: string, input: UpdateWorkspaceRequest): Promise<WorkspaceEnvelope> {
    return this.request<WorkspaceEnvelope>("PATCH", `/v2/workspaces/${encodeURIComponent(id)}`, {
      body: input,
    });
  }

  deleteWorkspace(id: string): Promise<void> {
    return this.request<void>("DELETE", `/v2/workspaces/${encodeURIComponent(id)}`);
  }

  reorderWorkspaces(ids: string[]): Promise<WorkspaceListEnvelope> {
    return this.request<WorkspaceListEnvelope>("PUT", "/v2/workspaces/order", { body: { ids } });
  }

  async getLatestCursor(id: string): Promise<number> {
    const batch = await this.request<EventBatch>(
      "GET",
      `/v2/sessions/${encodeURIComponent(id)}/events?limit=1`,
    );
    const next = Number.parseInt(batch.nextCursor ?? "0", 10);
    return Number.isFinite(next) ? next : 0;
  }

  deleteSession(id: string): Promise<void> {
    return this.request<void>("DELETE", `/v2/sessions/${encodeURIComponent(id)}`);
  }

  submitMessage(id: string, input: SubmitMessageRequest): Promise<MessageReceipt> {
    return this.request<MessageReceipt>(
      "POST",
      `/v2/sessions/${encodeURIComponent(id)}/messages`,
      { body: input },
    );
  }

  cancelSession(id: string): Promise<CancelResponse> {
    return this.request<CancelResponse>(
      "POST",
      `/v2/sessions/${encodeURIComponent(id)}/cancel`,
      { body: {} },
    );
  }

  resumeSession(id: string): Promise<ResumeResponse> {
    return this.request<ResumeResponse>(
      "POST",
      `/v2/sessions/${encodeURIComponent(id)}/resume`,
      { body: {} },
    );
  }

  restartHost(): Promise<ServiceInfo> {
    return this.request<ServiceInfo>("POST", "/v2/host/restart", {
      body: {},
      timeoutMs: 60_000,
    });
  }

  async stopService(): Promise<void> {
    try {
      await this.request<StopResponse>("POST", "/v2/service/stop", { body: {}, timeoutMs: 5_000 });
    } catch (error) {
      if (!(error instanceof CliError) || !error.message.startsWith("无法连接本地服务")) {
        throw error;
      }
    }
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (!isPidAlive(this.discovery.pid)) break;
      await delay(100);
    }
    if (isPidAlive(this.discovery.pid)) {
      throw new CliError("等待本地服务停止超时");
    }
    const paths = hipsPaths(this.discovery.home);
    const leftovers: string[] = [];
    if (fs.existsSync(paths.serviceFile)) leftovers.push("run/service.json");
    if (fs.existsSync(paths.serviceLockFile)) leftovers.push("run/service.lock");
    if (fs.existsSync(paths.hiboApiFile)) leftovers.push("run/api.json");
    if (leftovers.length > 0) {
      throw new CliError(`本地服务进程已退出，但运行文件仍残留: ${leftovers.join("、")}`);
    }
  }

  async *streamEvents(
    id: string,
    options: { after?: number; turnId?: string; signal?: AbortSignal } = {},
  ): AsyncGenerator<TurnEvent, void, unknown> {
    const params = new URLSearchParams();
    params.set("after", String(options.after ?? 0));
    if (options.turnId) params.set("turnId", options.turnId);
    const url = `${this.baseUrl}/v2/sessions/${encodeURIComponent(id)}/events?${params.toString()}`;
    let response: Response;
    try {
      response = await fetch(url, {
        headers: {
          Authorization: `Bearer ${this.discovery.token}`,
          Accept: "text/event-stream",
        },
        signal: options.signal,
      });
    } catch (error) {
      if (options.signal?.aborted) return;
      throw new CliError(`无法连接本地服务: ${(error as Error).message}`);
    }
    if (!response.ok) {
      const text = await response.text();
      let message = text;
      try {
        const parsed = JSON.parse(text) as Partial<ErrorEnvelope>;
        if (parsed.error?.message) message = `${parsed.error.code}: ${parsed.error.message}`;
      } catch {
        // Keep raw text.
      }
      throw new CliError(`事件流失败 (${response.status}): ${message}`);
    }
    if (!response.body) return;
    try {
      for await (const event of readSseEvents(response.body)) yield event;
    } catch (error) {
      if (options.signal?.aborted) return;
      throw new CliError(`事件流中断: ${(error as Error).message}`);
    }
  }
}
