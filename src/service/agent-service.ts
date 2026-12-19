import type { AttachmentRecord, MessageReceipt, SessionSnapshot, TurnEvent } from "hibo";
import { AppError, mapHiboCode, mapHiboError } from "../shared/errors.js";
import { readSseEvents } from "../shared/sse.js";
import type { Logger } from "../shared/log.js";
import type { HipsPaths } from "../shared/paths.js";
import {
  DEFAULT_WORKSPACE_ID,
  SERVICE_PROTOCOL,
  SERVICE_VERSION,
  type CancelResponse,
  type Delivery,
  type EventBatch,
  type HostInfo,
  type HostRunningInfo,
  type DiscoverModelsRequest,
  type LastTurnSummary,
  type ModelConfigView,
  type ModelOption,
  type ResumeResponse,
  type ServiceInfo,
  type SessionDetail,
  type SessionMeta,
  type SessionStatus,
  type SessionSummary,
  type TurnOutcome,
  type UpdateModelConfigRequest,
  type UpdateModelConfigResponse,
  type WorkspaceMeta,
} from "../shared/protocol.js";
import type { HostManager } from "./host-manager.js";
import {
  ModelConfigInputError,
  readModelConfig as readProfileModelConfig,
  readModelSecret,
  updateModelConfig as updateProfileModelConfig,
  validateModelEndpoint,
} from "./profile.js";
import {
  openAttachmentWithSystemProgram,
  readAttachmentContent,
  type AttachmentContent,
} from "./attachment-files.js";
import type { CreateSessionInput, SessionMetaStore } from "./session-meta.js";
import type {
  CreateWorkspaceInput,
  UpdateWorkspaceInput,
  WorkspaceStore,
} from "./workspace-store.js";

export interface AgentServiceOptions {
  paths: HipsPaths;
  store: SessionMetaStore;
  workspaceStore: WorkspaceStore;
  hostManager: HostManager;
  logger: Logger;
}

export interface SubmitMessageInput {
  clientId: string;
  text: string;
  attachmentIds: string[];
  delivery: Delivery;
}

function isBusySnapshot(snapshot: SessionSnapshot): boolean {
  return Boolean(snapshot.active_turn) || snapshot.pending_inputs.length > 0 || Boolean(snapshot.blocked);
}

function hiboHttpError(status: number, text: string): AppError {
  try {
    const parsed = JSON.parse(text) as {
      error?: { code?: string; message?: string; retryable?: boolean };
    };
    const info = parsed.error;
    if (info && typeof info.code === "string") {
      return mapHiboCode(info.code, info.message ?? info.code, Boolean(info.retryable));
    }
  } catch {
    // Fall through to status mapping.
  }
  if (status === 404) return AppError.notFound("hibo 会话或 Turn 不存在");
  if (status === 400) return AppError.invalidRequest("hibo 请求参数不合法");
  return AppError.hostUnavailable(`hibo Host 事件流失败 (${status})`);
}

const MODEL_DISCOVERY_TIMEOUT_MS = 10_000;

async function fetchProviderModels(
  provider: "openai-compatible" | "anthropic",
  baseUrl: string,
  apiKey: string,
): Promise<ModelOption[]> {
  const url = provider === "anthropic" ? `${baseUrl}/v1/models` : `${baseUrl}/models`;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (apiKey) {
    if (provider === "anthropic") {
      headers["x-api-key"] = apiKey;
    } else {
      headers.Authorization = `Bearer ${apiKey}`;
    }
  }
  if (provider === "anthropic") headers["anthropic-version"] = "2023-06-01";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MODEL_DISCOVERY_TIMEOUT_MS);
  try {
    let response: Awaited<ReturnType<typeof fetch>>;
    try {
      response = await fetch(url, {
        headers,
        signal: controller.signal,
        redirect: "manual",
      });
    } catch (error) {
      if (controller.signal.aborted) {
        throw AppError.providerUnavailable("连接模型服务超时");
      }
      throw AppError.providerUnavailable(
        `连接模型服务失败: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (response.status >= 300 && response.status < 400) {
      throw AppError.providerUnavailable(
        `模型服务返回重定向 (${response.status})，请直接填写最终地址`,
      );
    }
    if (!response.ok) {
      let text = "";
      try {
        text = await response.text();
      } catch {
        if (controller.signal.aborted) {
          throw AppError.providerUnavailable("连接模型服务超时");
        }
      }
      let detail = "";
      try {
        const parsed = JSON.parse(text) as { error?: { message?: unknown } | string };
        if (typeof parsed.error === "string") detail = parsed.error;
        else if (typeof parsed.error?.message === "string") detail = parsed.error.message;
      } catch {
        // Keep the status-only message.
      }
      throw AppError.providerUnavailable(
        `模型服务返回 ${response.status}${detail ? `: ${detail}` : ""}`,
      );
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      if (controller.signal.aborted) {
        throw AppError.providerUnavailable("连接模型服务超时");
      }
      throw AppError.providerUnavailable("模型服务返回无效的模型列表");
    }
    const data =
      payload && typeof payload === "object"
        ? (payload as { data?: unknown; models?: unknown })
        : null;
    const items = Array.isArray(data?.data)
      ? data.data
      : Array.isArray(data?.models)
        ? data.models
        : null;
    if (!items) throw AppError.providerUnavailable("模型服务未返回模型列表");
    const models: ModelOption[] = [];
    const seen = new Set<string>();
    for (const item of items) {
      const id =
        typeof item === "string"
          ? item
          : item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string"
            ? (item as { id: string }).id
            : "";
      if (!id || seen.has(id)) continue;
      seen.add(id);
      models.push({ id });
    }
    models.sort((left, right) => left.id.localeCompare(right.id));
    return models;
  } finally {
    clearTimeout(timer);
  }
}

function statusOf(snapshot: SessionSnapshot | null): SessionStatus {
  if (!snapshot) return "unknown";
  if (snapshot.blocked) return "blocked";
  if (isBusySnapshot(snapshot)) return "running";
  return "idle";
}

function lastTurnOf(snapshot: SessionSnapshot): LastTurnSummary | null {
  for (let index = snapshot.turns.length - 1; index >= 0; index -= 1) {
    const turn = snapshot.turns[index];
    if (!turn || turn.status === "running" || !turn.ended_at) continue;
    const status = turn.status as TurnOutcome;
    return { turnId: turn.turn_id, status, endedAt: turn.ended_at };
  }
  return null;
}

export function applyWorkingDirectoryContext(text: string, workingDirectory: string): string {
  return `[当前工作目录：${workingDirectory}]\n${text}`;
}

export class AgentService {
  private historyCache = new Map<string, { base: number; events: Map<number, TurnEvent> }>();

  constructor(private readonly options: AgentServiceOptions) {}

  private get store(): SessionMetaStore {
    return this.options.store;
  }

  private get workspaceStore(): WorkspaceStore {
    return this.options.workspaceStore;
  }

  private get hostManager(): HostManager {
    return this.options.hostManager;
  }

  private get logger(): Logger {
    return this.options.logger;
  }

  private async sdk<T>(operation: (client: ReturnType<HostManager["currentClient"]>) => Promise<T>): Promise<T> {
    const client = this.hostManager.currentClient();
    try {
      return await operation(client);
    } catch (error) {
      throw mapHiboError(error);
    }
  }

  async info(): Promise<ServiceInfo> {
    return {
      version: SERVICE_VERSION,
      protocol: SERVICE_PROTOCOL,
      home: this.options.paths.home,
      defaultWorkspace: this.workspaceStore.defaultWorkspace().path,
      host: await this.hostInfo(),
    };
  }

  getModelConfig(): ModelConfigView {
    return readProfileModelConfig(this.options.paths.home);
  }

  async discoverModels(input: DiscoverModelsRequest): Promise<ModelOption[]> {
    let endpoint: { provider: "openai-compatible" | "anthropic"; baseUrl: string };
    try {
      endpoint = validateModelEndpoint(input);
    } catch (error) {
      if (error instanceof ModelConfigInputError) {
        throw AppError.invalidRequest(error.message);
      }
      throw error;
    }
    let apiKey = input.apiKey === undefined ? "" : input.apiKey.trim();
    if (input.apiKey === undefined) {
      try {
        const stored = readModelSecret(this.options.paths.home);
        if (
          stored.provider === endpoint.provider &&
          stored.baseUrl.replace(/\/+$/, "") === endpoint.baseUrl
        ) {
          apiKey = stored.apiKey.trim();
        }
      } catch {
        // Discovery can continue without a stored key.
      }
    }
    return fetchProviderModels(endpoint.provider, endpoint.baseUrl, apiKey);
  }

  async updateModelConfig(input: UpdateModelConfigRequest): Promise<UpdateModelConfigResponse> {
    if (await this.hasActiveTurns()) {
      throw AppError.busy("存在运行中的会话或待处理输入，稍后再修改模型配置");
    }
    let modelConfig: ModelConfigView;
    try {
      modelConfig = updateProfileModelConfig(this.options.paths.home, input);
    } catch (error) {
      if (error instanceof ModelConfigInputError) {
        throw AppError.invalidRequest(error.message);
      }
      throw error;
    }
    try {
      await this.hostManager.restart();
    } catch (error) {
      throw AppError.hostUnavailable(
        `模型配置已保存，但 hibo Host 重启失败: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return { modelConfig, info: await this.info() };
  }

  listWorkspaces(): WorkspaceMeta[] {
    return this.workspaceStore.list();
  }

  createWorkspace(input: CreateWorkspaceInput): WorkspaceMeta {
    return this.workspaceStore.create(input);
  }

  updateWorkspace(id: string, input: UpdateWorkspaceInput): WorkspaceMeta {
    const previous = this.workspaceStore.require(id);
    const next = this.workspaceStore.update(id, input);
    if (next.path !== previous.path) {
      this.store.updateWorkingDirectoryByWorkspace(id, next.path);
    }
    return next;
  }

  async deleteWorkspace(id: string): Promise<void> {
    this.workspaceStore.require(id);
    if (id === DEFAULT_WORKSPACE_ID) {
      throw AppError.invalidRequest("默认工作区不能删除");
    }
    const sessions = this.store.list().filter((session) => session.workspaceId === id);
    for (const session of sessions) {
      await this.deleteSession(session.id);
    }
    this.workspaceStore.delete(id);
  }

  reorderWorkspaces(ids: string[]): WorkspaceMeta[] {
    return this.workspaceStore.reorder(ids);
  }

  async hostInfo(): Promise<HostInfo> {
    let client;
    try {
      client = this.hostManager.currentClient();
    } catch (error) {
      return { status: "unavailable", message: (error as Error).message };
    }
    try {
      const info = await client.info();
      return { ...info, status: "running" } as HostRunningInfo;
    } catch (error) {
      const mapped = mapHiboError(error);
      return { status: "unavailable", message: mapped.message };
    }
  }

  async listSessions(): Promise<SessionSummary[]> {
    const metas = this.store.list();
    return Promise.all(
      metas.map(async (session) => {
        try {
          const snapshot = await this.snapshot(session.id);
          return { session, status: statusOf(snapshot), lastTurn: lastTurnOf(snapshot) };
        } catch (error) {
          this.logger.warn(`session status unavailable: ${session.id}: ${(error as Error).message}`);
          return { session, status: "unknown" as const, lastTurn: null };
        }
      }),
    );
  }

  createSession(input: CreateSessionInput): SessionMeta {
    return this.store.create(input);
  }

  async getSession(id: string): Promise<SessionDetail> {
    const session = this.store.require(id);
    try {
      const snapshot = await this.snapshot(id);
      return { session, status: statusOf(snapshot), snapshot };
    } catch (error) {
      const mapped = mapHiboError(error);
      if (mapped.code === "host_unavailable" || mapped.code === "timeout") {
        return { session, status: "unknown", snapshot: null };
      }
      throw mapped;
    }
  }

  renameSession(id: string, title: string): SessionMeta {
    const meta = this.store.rename(id, title);
    if (!meta) throw AppError.notFound(`会话不存在: ${id}`);
    return meta;
  }

  setSessionArchived(id: string, archived: boolean): SessionMeta {
    const meta = this.store.setArchived(id, archived);
    if (!meta) throw AppError.notFound(`会话不存在: ${id}`);
    return meta;
  }

  async submitMessage(id: string, input: SubmitMessageInput): Promise<MessageReceipt> {
    const meta = this.store.require(id);
    const text = applyWorkingDirectoryContext(input.text, meta.workingDirectory);
    const session = this.hostManager.currentClient().session(id);
    let receipt: MessageReceipt;
    try {
      receipt = await session.submitMessage({
        clientId: input.clientId,
        text,
        attachmentIds: input.attachmentIds,
        delivery: input.delivery,
      });
    } catch (error) {
      throw mapHiboError(error);
    }
    try {
      this.store.touch(id);
    } catch (error) {
      this.logger.warn(`update session timestamp failed: ${id}: ${(error as Error).message}`);
    }
    return receipt;
  }

  async cancelSession(id: string): Promise<CancelResponse> {
    this.store.require(id);
    const result = await this.sdk((client) => client.session(id).cancel());
    const status = typeof result.status === "string" ? result.status : "running";
    return { sessionId: id, status };
  }

  async resumeSession(id: string): Promise<ResumeResponse> {
    this.store.require(id);
    const result = await this.sdk((client) => client.session(id).resume());
    const accepted = typeof result.accepted === "boolean" ? result.accepted : true;
    return { sessionId: id, accepted };
  }

  async deleteSession(id: string): Promise<void> {
    const meta = this.store.get(id);
    if (!meta) return;
    try {
      const session = this.hostManager.currentClient().session(id);
      await session.deleteData();
    } catch (error) {
      const mapped = mapHiboError(error);
      if (mapped.code !== "not_found") throw mapped;
    }
    this.store.delete(id);
    this.historyCache.delete(id);
  }

  async eventsJson(id: string, after: number, turnId?: string): Promise<EventBatch> {
    this.store.require(id);
    const result = await this.sdk((client) => {
      const session = client.session(id);
      return turnId
        ? session.turnEvents(turnId, { after })
        : session.eventsJson({ after });
    });
    return { nextCursor: result.next_cursor, events: result.events };
  }

  async eventsPage(
    id: string,
    options: { before?: number; limit: number },
  ): Promise<EventBatch> {
    this.store.require(id);
    let before = options.before;
    if (before === undefined) {
      const snapshot = await this.snapshot(id);
      before = typeof snapshot.next_seq === "number" ? snapshot.next_seq + 1 : 1;
    }
    if (before <= 1) {
      return { nextCursor: "0", events: [], hasMore: false };
    }
    const limit = options.limit;
    const chunk = Math.max(limit * 4, 200);
    const latestRequest = options.before === undefined;
    let cache = this.historyCache.get(id);
    if (latestRequest) {
      const freshLower = Math.max(0, before - 1 - chunk);
      const result = await this.sdk((client) =>
        client.session(id).eventsJson({ after: freshLower }),
      );
      cache = { base: freshLower, events: new Map() };
      for (const event of result.events) {
        const cursor = Number(event.cursor);
        if (Number.isFinite(cursor)) cache.events.set(cursor, event);
      }
      this.historyCache.set(id, cache);
    } else if (!cache) {
      cache = { base: before, events: new Map() };
      this.historyCache.set(id, cache);
    }

    for (let attempt = 0; attempt < 24; attempt += 1) {
      const events = [...cache.events.values()]
        .filter((event) => {
          const cursor = Number(event.cursor);
          return Number.isFinite(cursor) && cursor < before!;
        })
        .sort((left, right) => Number(left.cursor) - Number(right.cursor));
      let start = Math.max(0, events.length - limit);
      while (start > 0) {
        const event = events[start];
        if (!event) break;
        if (event.type === "message.accepted") break;
        if (event.type === "turn.started") {
          const previous = events[start - 1];
          if (previous?.type === "message.accepted") start -= 1;
          break;
        }
        start -= 1;
      }
      const enough = events.length >= limit;
      const safeBoundary =
        start > 0 || cache.base === 0 || events[0]?.type === "message.accepted";
      if (start > 0 || (enough && safeBoundary) || cache.base === 0) {
        const page = events.slice(start);
        return {
          nextCursor: page.at(-1)?.cursor ?? "0",
          events: page,
          hasMore: start > 0 || cache.base > 0,
        };
      }
      const fetchLower = Math.max(0, cache.base - chunk);
      if (fetchLower === cache.base) {
        const page = events.slice(start);
        return {
          nextCursor: page.at(-1)?.cursor ?? "0",
          events: page,
          hasMore: false,
        };
      }
      const result = await this.sdk((client) =>
        client.session(id).eventsJson({ after: fetchLower }),
      );
      for (const event of result.events) {
        const cursor = Number(event.cursor);
        if (Number.isFinite(cursor)) cache.events.set(cursor, event);
      }
      cache.base = fetchLower;
    }
    throw AppError.internal("会话历史分页超过最大窗口");
  }

  async openEventStream(
    id: string,
    options: { after: number; turnId?: string | null; signal: AbortSignal },
  ): Promise<AsyncGenerator<TurnEvent, void, unknown>> {
    this.store.require(id);
    const connection = this.hostManager.connection();
    const combined = AbortSignal.any([options.signal, connection.signal]);
    const route = options.turnId
      ? `/v1/turns/${encodeURIComponent(options.turnId)}/events?after=${options.after}`
      : `/v1/sessions/${encodeURIComponent(id)}/events?after=${options.after}`;
    let response: Response;
    try {
      response = await fetch(`${connection.baseUrl}${route}`, {
        headers: {
          Authorization: `Bearer ${connection.token}`,
          Accept: "text/event-stream",
        },
        signal: combined,
      });
    } catch (error) {
      if (combined.aborted) {
        return (async function* () {
          // The client or host generation ended before the stream opened.
        })();
      }
      throw mapHiboError(error);
    }
    if (!response.ok) {
      const text = await response.text();
      throw hiboHttpError(response.status, text);
    }
    if (!response.body) throw AppError.internal("hibo 事件流没有响应体");
    const body = response.body;
    return (async function* () {
      try {
        for await (const event of readSseEvents(body)) yield event;
      } catch (error) {
        if (combined.aborted) return;
        throw mapHiboError(error);
      }
    })();
  }

  async uploadAttachment(
    name: string,
    bytes: Uint8Array,
    mediaType: string,
  ): Promise<AttachmentRecord> {
    return this.sdk((client) => client.uploadAttachment(name, bytes, mediaType));
  }

  readAttachment(artifact: string): AttachmentContent {
    return readAttachmentContent(this.options.paths, artifact);
  }

  openAttachment(artifact: string): Promise<void> {
    return openAttachmentWithSystemProgram(this.options.paths, artifact);
  }

  async hasActiveTurns(): Promise<boolean> {
    const metas = this.store.list();
    if (metas.length === 0) return false;
    let results: SessionSnapshot[];
    try {
      const client = this.hostManager.currentClient();
      results = await Promise.all(metas.map((meta) => client.session(meta.id).snapshot()));
    } catch (error) {
      const mapped = mapHiboError(error);
      if (mapped.code === "host_unavailable" || mapped.code === "timeout") return false;
      throw mapped;
    }
    return results.some((snapshot) => isBusySnapshot(snapshot));
  }

  private async snapshot(id: string): Promise<SessionSnapshot> {
    return this.sdk((client) => client.session(id).snapshot());
  }
}
