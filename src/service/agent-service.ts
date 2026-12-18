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
  type LastTurnSummary,
  type ResumeResponse,
  type ServiceInfo,
  type SessionDetail,
  type SessionMeta,
  type SessionStatus,
  type SessionSummary,
  type TurnOutcome,
  type WorkspaceMeta,
} from "../shared/protocol.js";
import type { HostManager } from "./host-manager.js";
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
