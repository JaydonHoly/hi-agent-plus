import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AttachmentRecord, MessageReceipt, SessionSnapshot, TurnEvent } from "hibo";
import { AppError, mapHiboCode, mapHiboError } from "../shared/errors.js";
import { readSseEvents } from "../shared/sse.js";
import type { Logger } from "../shared/log.js";
import type { HipsPaths } from "../shared/paths.js";

function decodeArtifactBytes(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder("gbk").decode(bytes);
    } catch {
      return Buffer.from(bytes).toString("utf8");
    }
  }
}

function extractRawJsonString(raw: string, key: string): string | undefined {
  const marker = new RegExp(`"${key}"\\s*:\\s*"`).exec(raw);
  if (!marker) return undefined;
  let index = marker.index + marker[0].length;
  let value = "";
  while (index < raw.length) {
    const char = raw[index];
    if (char === '"') return value;
    if (char === "\\") {
      const next = raw[index + 1];
      if (next === undefined) break;
      switch (next) {
        case "n":
          value += "\n";
          index += 2;
          break;
        case "r":
          value += "\r";
          index += 2;
          break;
        case "t":
          value += "\t";
          index += 2;
          break;
        case "b":
          value += "\b";
          index += 2;
          break;
        case "f":
          value += "\f";
          index += 2;
          break;
        case "u": {
          const hex = raw.slice(index + 2, index + 6);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) {
            value += String.fromCharCode(parseInt(hex, 16));
            index += 6;
          } else {
            index = raw.length;
          }
          break;
        }
        default:
          value += next;
          index += 2;
      }
      continue;
    }
    value += char;
    index += 1;
  }
  return value;
}

function extractRawJsonNumber(
  raw: string,
  ...keys: string[]
): number | undefined {
  for (const key of keys) {
    const match = new RegExp(`"${key}"\\s*:\\s*(-?\\d+(?:\\.\\d+)?)`).exec(raw);
    if (match?.[1]) {
      const value = Number(match[1]);
      if (Number.isFinite(value)) return value;
    }
  }
  return undefined;
}

function extractRawJsonBoolean(raw: string, key: string): boolean | undefined {
  const match = new RegExp(`"${key}"\\s*:\\s*(true|false)`).exec(raw);
  return match ? match[1] === "true" : undefined;
}

function repairToolPreviewEvent(event: TurnEvent): TurnEvent {
  if (event.type !== "tool.result" || !event.data) return event;
  const rawPreview = event.data.preview;
  if (typeof rawPreview !== "string" || !rawPreview.trim()) return event;
  let parsed: Record<string, unknown> | null = null;
  try {
    const value: unknown = JSON.parse(rawPreview);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      parsed = value as Record<string, unknown>;
    }
  } catch {
    parsed = null;
  }
  const rawOutput =
    parsed?.output && typeof parsed.output === "object" && !Array.isArray(parsed.output)
      ? (parsed.output as Record<string, unknown>)
      : null;
  const looksLikeEnvelope =
    rawOutput !== null ||
    (/"output"\s*:/.test(rawPreview) &&
      /"(?:exit_code|exitCode|duration_ms|durationMs|status)"/.test(rawPreview));
  if (!looksLikeEnvelope) return event;
  const artifactPath =
    typeof rawOutput?.path === "string"
      ? rawOutput.path
      : extractRawJsonString(rawPreview, "path");
  if (!artifactPath) return event;
  if (!/[/\\]\.hips[/\\]data[/\\]artifacts[/\\]/i.test(artifactPath)) return event;

  let statSize: number | undefined;
  let decoded: string | undefined;
  try {
    const stat = fs.statSync(artifactPath);
    if (stat.isFile() && stat.size <= 2 * 1024 * 1024) {
      statSize = stat.size;
      decoded = decodeArtifactBytes(fs.readFileSync(artifactPath));
    }
  } catch {
    decoded = undefined;
  }

  const fallbackPreview =
    decoded ??
    (typeof rawOutput?.preview === "string"
      ? rawOutput.preview
      : extractRawJsonString(rawPreview, "preview") ?? "");
  if (!parsed && decoded === undefined && !fallbackPreview) return event;
  const truncated =
    (typeof rawOutput?.truncated === "boolean"
      ? rawOutput.truncated
      : extractRawJsonBoolean(rawPreview, "truncated")) === true ||
    (decoded !== undefined && decoded.length > 8192);
  const next: Record<string, unknown> = {
    ...(parsed ?? {}),
    duration_ms:
      parsed?.duration_ms ??
      extractRawJsonNumber(rawPreview, "duration_ms", "durationMs"),
    exit_code:
      parsed?.exit_code ??
      extractRawJsonNumber(rawPreview, "exit_code", "exitCode"),
    output: {
      ...(rawOutput ?? {}),
      bytes:
        (typeof rawOutput?.bytes === "number" ? rawOutput.bytes : undefined) ??
        statSize ??
        Buffer.byteLength(fallbackPreview),
      path: artifactPath,
      preview: fallbackPreview.slice(0, 8192),
      truncated,
    },
    status:
      parsed?.status ??
      extractRawJsonString(rawPreview, "status") ??
      "exited",
  };
  return {
    ...event,
    data: { ...event.data, preview: JSON.stringify(next) },
  };
}
import {
  DEFAULT_WORKSPACE_ID,
  SERVICE_PROTOCOL,
  SERVICE_VERSION,
  type CancelResponse,
  type Delivery,
  type EventBatch,
  type HostInfo,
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
  type SkillSummary,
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
import {
  buildPreviewInfo,
  openSessionFileWithSystemProgram,
  readSessionFile,
  resolveSessionFilePath,
  verifyPreviewTicket,
  type PreviewFileContent,
  type PreviewFileInfo,
  type SessionFileOpenMode,
} from "./preview-files.js";
import { resolveSystemFileIcon } from "./file-icons.js";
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
  return Boolean(snapshot.blocked) || snapshot.turns.some((turn) => turn.status === "running");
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
    if (!turn || turn.status === "running") continue;
    return { turnId: turn.turn_id, status: turn.status as TurnOutcome };
  }
  return null;
}

export function applyWorkingDirectoryContext(text: string, workingDirectory: string): string {
  return `[当前工作目录：${workingDirectory}]\n${text}`;
}

interface HistoryCache {
  latestSeq: number;
  complete: boolean;
  events: Map<number, TurnEvent>;
}

// 会话事件分页缓存上限。超过后按最旧会话或最旧事件淘汰。
const HISTORY_CACHE_MAX_SESSIONS = 8;
const HISTORY_CACHE_MAX_EVENTS = 2000;

export class AgentService {
  private historyCache = new Map<string, HistoryCache>();
  private readonly previewSecret = crypto.randomBytes(32);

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

  listSkills(): SkillSummary[] {
    const root = this.options.paths.skillsDir;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      return [];
    }
    const skills: SkillSummary[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const file = path.join(root, entry.name, "SKILL.md");
      try {
        const content = fs.readFileSync(file, "utf8");
        const meta: Record<string, string> = {};
        const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
        if (frontmatter?.[1]) {
          for (const line of frontmatter[1].split(/\r?\n/)) {
            const separator = line.indexOf(":");
            if (separator <= 0) continue;
            const key = line.slice(0, separator).trim();
            let value = line.slice(separator + 1).trim();
            if (
              (value.startsWith('"') && value.endsWith('"')) ||
              (value.startsWith("'") && value.endsWith("'"))
            ) {
              value = value.slice(1, -1);
            }
            meta[key] = value;
          }
        }
        const name = meta.name?.trim() || entry.name;
        if (!name) continue;
        skills.push({ name, description: meta.description?.trim() || "" });
      } catch {
        // Ignore unreadable or malformed skill directories.
      }
    }
    return skills.sort((left, right) => left.name.localeCompare(right.name));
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
      throw AppError.busy("存在运行中或阻塞的会话，稍后再修改模型配置");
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
    try {
      await this.hostManager.health();
      let model: string | undefined;
      try {
        model = readProfileModelConfig(this.options.paths.home).model;
      } catch {
        // Host health is still reportable when the model config cannot be read.
      }
      return model ? { status: "running", model } : { status: "running" };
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
      receipt = await session.send(text, {
        clientId: input.clientId,
        attachments: input.attachmentIds,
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
      await session.delete();
    } catch (error) {
      const mapped = mapHiboError(error);
      if (mapped.code !== "not_found") throw mapped;
    }
    this.store.delete(id);
    this.historyCache.delete(id);
  }

  async eventsJson(id: string, after: number, turnId?: string): Promise<EventBatch> {
    this.store.require(id);
    const events = await this.fetchHostEvents(id, after, turnId);
    let lastSeq = after;
    for (const event of events) {
      if (typeof event.seq === "number" && event.seq > lastSeq) lastSeq = event.seq;
    }
    return { nextCursor: String(lastSeq), events };
  }

  async eventsPage(
    id: string,
    options: { before?: number; limit: number },
  ): Promise<EventBatch> {
    this.store.require(id);
    let cache = this.getHistoryCache(id);
    let source: TurnEvent[] | null = null;
    if (
      !cache ||
      (options.before !== undefined &&
        (!cache.complete || options.before > cache.latestSeq + 1))
    ) {
      const fresh = await this.loadFreshHistoryCache(id);
      cache = fresh.cache;
      source = fresh.events;
    } else if (options.before === undefined) {
      await this.loadHistoryCache(id, cache, cache.latestSeq, false);
    }

    const fromCacheLatest = source === null && options.before === undefined;
    let page = this.buildHistoryPage(source ?? [...cache.events.values()], options);
    if (
      fromCacheLatest &&
      !cache.complete &&
      page.start === 0 &&
      page.events.length > 0 &&
      page.events[0]?.type !== "message.accepted"
    ) {
      const fresh = await this.loadFreshHistoryCache(id);
      cache = fresh.cache;
      source = fresh.events;
      page = this.buildHistoryPage(source, options);
    }
    const hasMore = page.start > 0 || (fromCacheLatest && source === null && !cache.complete);
    return { nextCursor: page.nextCursor, events: page.events, hasMore };
  }

  private buildHistoryPage(
    allEvents: TurnEvent[],
    options: { before?: number; limit: number },
  ): { start: number; nextCursor: string; events: TurnEvent[] } {
    const before = options.before;
    const events = allEvents
      .filter(
        (event) =>
          typeof event.seq === "number" &&
          Number.isFinite(event.seq) &&
          (before === undefined || event.seq < before),
      )
      .sort((left, right) => (left.seq ?? 0) - (right.seq ?? 0));
    let start = Math.max(0, events.length - options.limit);
    while (start > 0) {
      const event = events[start];
      if (!event) break;
      if (event.type === "message.accepted") break;
      if (event.type === "turn.started") {
        if (events[start - 1]?.type === "message.accepted") start -= 1;
        break;
      }
      start -= 1;
    }
    const page = events.slice(start);
    const lastSeq = page.at(-1)?.seq;
    return {
      start,
      nextCursor: typeof lastSeq === "number" && Number.isFinite(lastSeq) ? String(lastSeq) : "0",
      events: page,
    };
  }

  private async loadFreshHistoryCache(
    id: string,
  ): Promise<{ cache: HistoryCache; events: TurnEvent[] }> {
    const fresh: HistoryCache = { latestSeq: 0, complete: false, events: new Map() };
    const events = await this.loadHistoryCache(id, fresh, 0, true);
    this.putHistoryCache(id, fresh);
    return { cache: fresh, events };
  }

  private getHistoryCache(id: string): HistoryCache | undefined {
    const cache = this.historyCache.get(id);
    if (!cache) return undefined;
    this.historyCache.delete(id);
    this.historyCache.set(id, cache);
    return cache;
  }

  private putHistoryCache(id: string, cache: HistoryCache): void {
    this.historyCache.delete(id);
    this.historyCache.set(id, cache);
    while (this.historyCache.size > HISTORY_CACHE_MAX_SESSIONS) {
      const oldest = this.historyCache.keys().next().value;
      if (oldest === undefined) break;
      this.historyCache.delete(oldest);
    }
  }

  private pruneHistoryCache(cache: HistoryCache): void {
    if (cache.events.size <= HISTORY_CACHE_MAX_EVENTS) return;
    const seqs = [...cache.events.keys()].sort((left, right) => left - right);
    const drop = cache.events.size - HISTORY_CACHE_MAX_EVENTS;
    for (let index = 0; index < drop; index += 1) {
      const seq = seqs[index];
      if (seq !== undefined) cache.events.delete(seq);
    }
    cache.complete = false;
  }

  private async loadHistoryCache(
    id: string,
    cache: HistoryCache,
    after: number,
    full: boolean,
  ): Promise<TurnEvent[]> {
    const events = await this.fetchHostEvents(id, after);
    for (const event of events) {
      if (typeof event.seq !== "number" || !Number.isFinite(event.seq)) continue;
      cache.events.set(event.seq, event);
      if (event.seq > cache.latestSeq) cache.latestSeq = event.seq;
    }
    if (full) cache.complete = true;
    this.pruneHistoryCache(cache);
    return events;
  }

  private async fetchHostEvents(id: string, after: number, turnId?: string): Promise<TurnEvent[]> {
    const connection = this.hostManager.connection();
    const params = new URLSearchParams({ after: String(after) });
    if (turnId) params.set("turn_id", turnId);
    let response: Response;
    try {
      response = await fetch(
        `${connection.baseUrl}/sessions/${encodeURIComponent(id)}/events?${params.toString()}`,
        { headers: { Accept: "application/json" } },
      );
    } catch (error) {
      throw mapHiboError(error);
    }
    if (!response.ok) {
      const text = await response.text();
      throw hiboHttpError(response.status, text);
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw AppError.internal("hibo 事件响应不是合法 JSON");
    }
    const events =
      payload && typeof payload === "object"
        ? (payload as { events?: unknown }).events
        : undefined;
    if (!Array.isArray(events)) throw AppError.internal("hibo 事件响应缺少 events");
    return (events as TurnEvent[]).map(repairToolPreviewEvent);
  }

  async openEventStream(
    id: string,
    options: { after: number; turnId?: string | null; signal: AbortSignal },
  ): Promise<AsyncGenerator<TurnEvent, void, unknown>> {
    this.store.require(id);
    const connection = this.hostManager.connection();
    const combined = AbortSignal.any([options.signal, connection.signal]);
    const params = new URLSearchParams({ after: String(options.after) });
    if (options.turnId) params.set("turn_id", options.turnId);
    const route = `/sessions/${encodeURIComponent(id)}/events?${params.toString()}`;
    let response: Response;
    try {
      response = await fetch(`${connection.baseUrl}${route}`, {
        headers: { Accept: "text/event-stream" },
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
        for await (const event of readSseEvents(body)) {
          yield repairToolPreviewEvent(event);
        }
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

  createFilePreview(sessionId: string, filePath: string): PreviewFileInfo {
    const meta = this.store.require(sessionId);
    const content = readSessionFile(meta.workingDirectory, filePath);
    return buildPreviewInfo(this.previewSecret, sessionId, content);
  }

  readPreviewFile(ticket: string): PreviewFileContent {
    const verified = verifyPreviewTicket(this.previewSecret, ticket);
    const meta = this.store.require(verified.sessionId);
    return readSessionFile(meta.workingDirectory, verified.path);
  }

  async openSessionFile(
    sessionId: string,
    filePath: string,
    mode: SessionFileOpenMode = "default",
  ): Promise<void> {
    const meta = this.store.require(sessionId);
    await openSessionFileWithSystemProgram(meta.workingDirectory, filePath, mode);
  }

  async getSessionFileIcon(
    sessionId: string,
    filePath: string,
  ): Promise<{ icon: string | null; appName?: string }> {
    const meta = this.store.require(sessionId);
    const { resolved } = resolveSessionFilePath(meta.workingDirectory, filePath);
    const result = await resolveSystemFileIcon(resolved);
    return result ? { icon: result.icon } : { icon: null };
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
