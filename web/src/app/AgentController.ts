import { ApiError, createApi, type HipsApi } from "../api/client.ts";
import {
  createTimelineStore,
  type TimelineEntry,
  type TimelineStore,
} from "hibo-dialogue-ui";
import {
  createHiboAdapter,
  type HiboAdapter,
} from "hibo-dialogue-ui/hibo";
import {
  autoTitle,
  errorText,
  pathKey,
  workspaceDisplayLabel,
} from "../core/format.ts";
import { needsModelSetup } from "../core/model-presets.ts";
import {
  lastTurnFromSnapshot,
  loadActiveSession,
  loadResumedTurns,
  loadSeenTurns,
  markSessionSeen,
  pruneResumedTurns,
  pruneSeenTurns,
  saveActiveSession,
  saveResumedTurns,
  saveSeenTurns,
  type ResumedTurnMarker,
  type ResumedTurnMarkers,
  type SeenTurns,
  type StorageLike,
} from "../core/workspaces.ts";
import type {
  AttachmentDraft,
  BlockedInfo,
  BootInfo,
  ConfirmDialogState,
  ConnectionStatus,
  DialogState,
  DirectoryListing,
  EventBatch,
  DiscoverModelsRequest,
  LastTurnSummary,
  ModelConfigView,
  ModelOption,
  PromptDialogState,
  ServiceInfo,
  SessionDetail,
  SessionMeta,
  SessionStatus,
  SessionSummary,
  SkillSummary,
  ThinkingLevel,
  ToastItem,
  ToastKind,
  TurnEvent,
  UpdateModelConfigRequest,
  WorkspaceMeta,
} from "../types.ts";

export interface ActiveState {
  mode: "draft" | "session";
  cwd: string;
  sessionId: string | null;
  workspaceId: string | null;
}

export interface AppState {
  ready: boolean;
  fatalError: string | null;
  info: ServiceInfo | null;
  hostAvailable: boolean;
  hostMessage: string;
  connectionStatus: ConnectionStatus;
  sessions: SessionSummary[];
  workspaces: WorkspaceMeta[];
  skills: SkillSummary[];
  seenTurns: SeenTurns;
  active: ActiveState;
  activeMeta: SessionMeta | null;
  sessionStatus: SessionStatus;
  blockedInfo: BlockedInfo | null;
  timelineStore: TimelineStore;
  cursor: number;
  loadingSession: boolean;
  loadingOlder: boolean;
  historyError: boolean;
  hasMoreHistory: boolean;
  submitting: boolean;
  attachments: AttachmentDraft[];
  composerText: string;
  composerFocusSignal: number;
  toasts: ToastItem[];
  dialog: DialogState | null;
  addWorkspaceOpen: boolean;
  settingsOpen: boolean;
  modelConfig: ModelConfigView | null;
  modelConfigLoading: boolean;
  modelConfigError: string | null;
  modelSetupRequired: boolean;
}

const HISTORY_PAGE_SIZE = 60;
const SESSION_CACHE_MAX = 5;
const MAX_CACHED_EVENTS = 1500;

type TimelineModelSnapshot = ReturnType<TimelineStore["getSnapshot"]>["model"];

interface CachedSessionState {
  events: TurnEvent[];
  model: TimelineModelSnapshot;
  cursor: number;
  oldestCursor: number;
  hasMoreHistory: boolean;
  status: SessionStatus;
  activeMeta: SessionMeta | null;
  blockedInfo: BlockedInfo | null;
}

type PromptOptions = Omit<PromptDialogState, "kind" | "id">;
type ConfirmOptions = Omit<ConfirmDialogState, "kind" | "id">;

function firstEventCursor(events: TurnEvent[]): number | null {
  let first: number | null = null;
  for (const event of events) {
    if (typeof event.seq !== "number" || !Number.isFinite(event.seq)) continue;
    if (first === null || event.seq < first) first = event.seq;
  }
  return first;
}

function entryKey(entry: TimelineEntry): string {
  if (entry.kind === "user") return `u:${entry.id}`;
  if (entry.kind === "assistant") return `t:${entry.id}`;
  return `s:${entry.id}`;
}

function isHostFailure(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    (error.code === "host_unavailable" ||
      error.code === "timeout" ||
      error.code === "network_error")
  );
}

function maxCursor(start: number, batch: EventBatch): number {
  let cursor = Number.isFinite(start) ? start : 0;
  const next = Number(batch.nextCursor);
  if (Number.isFinite(next) && next > cursor) cursor = next;
  for (const event of batch.events ?? []) {
    if (typeof event.seq === "number" && Number.isFinite(event.seq) && event.seq > cursor) {
      cursor = event.seq;
    }
  }
  return cursor;
}

function mergeSummaryFromDetail(sessions: SessionSummary[], detail: SessionDetail): SessionSummary[] {
  const meta = detail.session;
  const lastTurn = lastTurnFromSnapshot(detail.snapshot?.turns);
  const exists = sessions.some((item) => item.session.id === meta.id);
  if (!exists) {
    return [{ session: meta, status: detail.status, lastTurn }, ...sessions];
  }
  return sessions.map((item) =>
    item.session.id === meta.id
      ? { ...item, session: meta, status: detail.status, lastTurn }
      : item,
  );
}

function mergeSummaryFromEvent(
  sessions: SessionSummary[],
  sessionId: string,
  patch: Partial<SessionSummary>,
): { sessions: SessionSummary[]; updated: SessionSummary | null } {
  let updated: SessionSummary | null = null;
  const next = sessions.map((item) => {
    if (item.session.id !== sessionId) return item;
    updated = { ...item, ...patch };
    return updated;
  });
  return { sessions: next, updated };
}

export class AgentController {
  private readonly api: HipsApi;
  private readonly storage: StorageLike;
  private state: AppState;
  private listeners = new Set<() => void>();
  private streamController: AbortController | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private infoTimer: ReturnType<typeof setInterval> | null = null;
  private toastTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private connectionTimer: ReturnType<typeof setTimeout> | null = null;
  private dialogResolver: ((value: string | boolean | null) => void) | null = null;
  private pendingIdentity: { key: string; clientId: string } | null = null;
  private oldestCursor = 0;
  private autoResumeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private autoResumeAttempts = new Map<string, number>();
  private resumedTurns: ResumedTurnMarkers = {};
  private contextEpoch = 0;
  private refreshInFlight = false;
  private infoInFlight = false;
  private modelConfigInFlight = false;
  private initializing = false;
  private disposed = false;
  private readonly timelineStore: TimelineStore;
  private readonly hiboAdapter: HiboAdapter;
  private readonly deliverableIconCache = new Map<string, Promise<string | null>>();
  private readonly sessionCache = new Map<string, CachedSessionState>();
  private activeSessionEvents: TurnEvent[] = [];
  private activeSessionCacheable = true;
  private visibilityHandler = (): void => {
    if (document.hidden) return;
    void this.refreshInfo();
    void this.refreshSessions();
    if (this.state.active.mode === "session" && this.state.active.sessionId) {
      this.ensureStream(this.state.active.sessionId, this.contextEpoch);
    }
  };

  constructor(options: { boot: BootInfo; storage: StorageLike; baseUrl?: string; api?: HipsApi }) {
    this.storage = options.storage;
    this.api =
      options.api ?? createApi({ token: options.boot.token, baseUrl: options.baseUrl });
    this.timelineStore = createTimelineStore([], { batching: false });
    this.hiboAdapter = createHiboAdapter({ store: this.timelineStore });
    this.state = {
      ready: false,
      fatalError: null,
      info: null,
      hostAvailable: true,
      hostMessage: "",
      connectionStatus: "connected",
      sessions: [],
      workspaces: [],
      skills: [],
      seenTurns: {},
      active: { mode: "draft", cwd: "", sessionId: null, workspaceId: null },
      activeMeta: null,
      sessionStatus: "idle",
      blockedInfo: null,
      timelineStore: this.timelineStore,
      cursor: 0,
      loadingSession: false,
      loadingOlder: false,
      historyError: false,
      hasMoreHistory: false,
      submitting: false,
      attachments: [],
      composerText: "",
      composerFocusSignal: 0,
      toasts: [],
      dialog: null,
      addWorkspaceOpen: false,
      settingsOpen: false,
      modelConfig: null,
      modelConfigLoading: false,
      modelConfigError: null,
      modelSetupRequired: false,
    };
  }

  private latestBlockedInfo(): BlockedInfo | null {
    const entries = this.timelineStore.getSnapshot().model.entries;
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index];
      if (entry?.kind === "assistant" && entry.status === "blocked" && entry.blocked) {
        return {
          code: entry.blocked.code,
          message: entry.blocked.message,
          retryable: entry.blocked.retryable !== false,
        };
      }
    }
    return null;
  }

  private lastBlockedTurnId(): string | null {
    const entries = this.timelineStore.getSnapshot().model.entries;
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index];
      if (entry?.kind === "assistant" && entry.status === "blocked") return entry.id;
    }
    return null;
  }

  private markBlockedTurnRunning(turnId?: string | null): boolean {
    const id = turnId ?? this.lastBlockedTurnId();
    if (!id) return false;
    const target = this.timelineStore
      .getSnapshot()
      .model.entries.find(
        (entry) => entry.id === id && entry.kind === "assistant" && entry.status === "blocked",
      );
    if (!target) return false;
    this.timelineStore.updateEntry(id, (entry) =>
      entry.kind === "assistant" && entry.status === "blocked"
        ? { ...entry, status: "running", blocked: null }
        : entry,
    );
    return true;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getState = (): AppState => this.state;

  private set(patch: Partial<AppState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  showToast(message: string, kind: ToastKind = "info"): void {
    if (this.disposed || !message) return;
    const id = crypto.randomUUID();
    const toast: ToastItem = { id, message, kind };
    this.set({ toasts: [...this.state.toasts, toast].slice(-3) });
    const timer = setTimeout(
      () => this.removeToast(id),
      kind === "error" ? 5000 : 3200,
    );
    this.toastTimers.set(id, timer);
  }

  removeToast(id: string): void {
    const timer = this.toastTimers.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.toastTimers.delete(id);
    }
    if (this.state.toasts.some((item) => item.id === id)) {
      this.set({ toasts: this.state.toasts.filter((item) => item.id !== id) });
    }
  }

  askPrompt(options: PromptOptions): Promise<string | null> {
    return new Promise((resolve) => {
      this.resolveDialog(this.state.dialog?.kind === "confirm" ? false : null);
      this.dialogResolver = (value) => resolve(typeof value === "string" ? value : null);
      this.set({ dialog: { ...options, kind: "prompt", id: crypto.randomUUID() } });
    });
  }

  askConfirm(options: ConfirmOptions): Promise<boolean> {
    return new Promise((resolve) => {
      this.resolveDialog(this.state.dialog?.kind === "prompt" ? null : false);
      this.dialogResolver = (value) => resolve(Boolean(value));
      this.set({ dialog: { ...options, kind: "confirm", id: crypto.randomUUID() } });
    });
  }

  resolveDialog(value: string | boolean | null): void {
    const dialog = this.state.dialog;
    const resolver = this.dialogResolver;
    this.dialogResolver = null;
    if (dialog) this.set({ dialog: null });
    if (resolver) resolver(value);
  }

  private defaultCwd(): string {
    const fallback = this.state.workspaces.find((item) => item.id === "default")?.path;
    return fallback || this.state.info?.defaultWorkspace || this.state.active.cwd || "";
  }

  private setResumedMarker(sessionId: string, marker: ResumedTurnMarker): void {
    this.resumedTurns = { ...this.resumedTurns, [sessionId]: marker };
    saveResumedTurns(this.storage, this.resumedTurns);
  }

  private clearResumedMarker(sessionId: string): void {
    if (!(sessionId in this.resumedTurns)) return;
    const next = { ...this.resumedTurns };
    delete next[sessionId];
    this.resumedTurns = next;
    saveResumedTurns(this.storage, next);
  }

  private syncResumedMarkers(sessions: SessionSummary[]): void {
    const next = pruneResumedTurns(this.resumedTurns, sessions);
    if (next !== this.resumedTurns) {
      this.resumedTurns = next;
      saveResumedTurns(this.storage, next);
    }
  }

  private clearStaleResumedMarkers(sessions: SessionSummary[]): void {
    for (const id of Object.keys(this.resumedTurns)) {
      const summary = sessions.find((item) => item.session.id === id);
      if (!summary) continue;
      if (summary.status !== "blocked" && summary.status !== "unknown") {
        this.clearResumedMarker(id);
      }
    }
  }

  private markerInvalidatedByEvents(sessionId: string, events: TurnEvent[]): boolean {
    const marker = this.resumedTurns[sessionId];
    if (!marker) return false;
    const invalidated = events.some((event) => {
      if (typeof event.seq !== "number" || !Number.isFinite(event.seq)) return false;
      if (event.seq <= marker.cursor) return false;
      return event.type === "turn.blocked" || event.type === "turn.ended" || event.type === "turn.started";
    });
    if (invalidated) this.clearResumedMarker(sessionId);
    return invalidated;
  }

  activeCwd(): string {
    return this.state.active.mode === "session"
      ? this.state.activeMeta?.workingDirectory ?? this.state.active.cwd
      : this.state.active.cwd;
  }

  private applyInfo(info: ServiceInfo): boolean {
    const wasAvailable = this.state.hostAvailable;
    const running = info?.host?.status === "running";
    const patch: Partial<AppState> = {
      info,
      hostAvailable: running,
      hostMessage: running ? "" : info?.host?.message ?? "无法连接 hibo Host",
    };
    if (!running) {
      this.clearConnectionTimer();
      patch.connectionStatus = "disconnected";
    } else if (!wasAvailable) {
      patch.connectionStatus = "restored";
      this.scheduleConnectedReset();
    }
    this.set(patch);
    return wasAvailable !== running;
  }

  private markHostUnavailable(message: string): void {
    this.clearConnectionTimer();
    this.set({ hostAvailable: false, hostMessage: message, connectionStatus: "disconnected" });
  }

  private clearConnectionTimer(): void {
    if (this.connectionTimer !== null) {
      clearTimeout(this.connectionTimer);
      this.connectionTimer = null;
    }
  }

  private scheduleConnectedReset(): void {
    this.clearConnectionTimer();
    this.connectionTimer = setTimeout(() => {
      this.connectionTimer = null;
      if (!this.disposed && this.state.connectionStatus === "restored") {
        this.set({ connectionStatus: "connected" });
      }
    }, 3500);
  }

  startNewDraft(cwd: string, options: { focus?: boolean } = {}): void {
    this.hiboAdapter.flush();
    this.cacheCurrentSession();
    this.contextEpoch += 1;
    this.stopStream();
    this.pendingIdentity = null;
    this.activeSessionEvents = [];
    this.activeSessionCacheable = true;
    saveActiveSession(this.storage, null);
    const fallbackCwd = cwd || this.defaultCwd();
    const workspace = this.state.workspaces.find(
      (item) => pathKey(item.path) === pathKey(fallbackCwd),
    );
    this.hiboAdapter.reset();
    const patch: Partial<AppState> = {
      active: {
        mode: "draft",
        cwd: workspace?.path ?? fallbackCwd,
        sessionId: null,
        workspaceId: workspace?.id ?? null,
      },
      activeMeta: null,
      sessionStatus: "idle",
      blockedInfo: null,
      cursor: 0,
      loadingSession: false,
      loadingOlder: false,
      historyError: false,
      hasMoreHistory: false,
      submitting: false,
      attachments: [],
      composerText: "",
    };
    if (options.focus !== false) patch.composerFocusSignal = this.state.composerFocusSignal + 1;
    this.set(patch);
  }

  setComposerText(text: string): void {
    this.set({ composerText: text });
  }

  private stopStream(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.streamController) {
      const controller = this.streamController;
      this.streamController = null;
      controller.abort();
    }
  }

  private scheduleReconnect(sessionId: string, epoch: number, attempt: number): void {
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    const delayMs = Math.min(1000 * 2 ** Math.min(attempt, 2), 5000);
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      if (this.disposed || epoch !== this.contextEpoch) return;
      if (this.state.active.mode !== "session" || this.state.active.sessionId !== sessionId) return;
      if (document.hidden || this.streamController) return;
      try {
        const info = await this.api.getInfo();
        const changed = this.applyInfo(info);
        if (changed && this.state.hostAvailable) {
          await this.refreshSessions();
        }
      } catch (error) {
        if (isHostFailure(error)) {
          this.markHostUnavailable(error.message);
        }
      }
      if (this.disposed || epoch !== this.contextEpoch) return;
      if (this.state.active.mode !== "session" || this.state.active.sessionId !== sessionId) return;
      if (this.streamController) return;
      void this.runStream(sessionId, epoch, attempt);
    }, delayMs);
  }

  private async runStream(sessionId: string, epoch: number, attempt: number): Promise<void> {
    if (this.disposed || epoch !== this.contextEpoch || this.state.loadingSession) return;
    if (this.state.active.mode !== "session" || this.state.active.sessionId !== sessionId) return;
    if (this.streamController) return;
    const controller = new AbortController();
    this.streamController = controller;
    try {
      for await (const event of this.api.eventsStream(sessionId, {
        after: this.state.cursor,
        signal: controller.signal,
      })) {
        if (controller.signal.aborted || epoch !== this.contextEpoch || this.disposed) return;
        this.handleEvent(sessionId, event);
      }
      if (controller.signal.aborted || epoch !== this.contextEpoch || this.disposed) return;
      this.streamController = null;
      this.scheduleReconnect(sessionId, epoch, 0);
    } catch (error) {
      if (controller.signal.aborted || epoch !== this.contextEpoch || this.disposed) return;
      this.streamController = null;
      if (isHostFailure(error)) {
        this.markHostUnavailable(error.message);
      }
      this.scheduleReconnect(sessionId, epoch, Math.min(attempt + 1, 4));
    }
  }

  private ensureStream(sessionId: string, epoch: number): void {
    if (this.disposed || epoch !== this.contextEpoch || this.state.loadingSession) return;
    if (this.state.active.mode !== "session" || this.state.active.sessionId !== sessionId) return;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.streamController) return;
    void this.runStream(sessionId, epoch, 0);
  }

  private handleEvent(sessionId: string, event: TurnEvent): void {
    const persistentSeq =
      typeof event.seq === "number" && Number.isFinite(event.seq) ? event.seq : null;
    if (persistentSeq !== null && persistentSeq <= this.state.cursor) return;
    this.recordActiveEvent(sessionId, event);
    if (event.type === "model.delta" || event.type === "tool.output.delta") {
      this.hiboAdapter.push(event);
      if (persistentSeq !== null) this.set({ cursor: persistentSeq });
      return;
    }
    this.hiboAdapter.push(event);
    this.hiboAdapter.flush();
    const patch: Partial<AppState> = {};
    if (persistentSeq !== null) patch.cursor = persistentSeq;
    const isActive = this.state.active.mode === "session" && this.state.active.sessionId === sessionId;
    if (event.type === "turn.started") {
      this.clearAutoResume(sessionId);
      this.clearResumedMarker(sessionId);
      if (isActive) {
        patch.sessionStatus = "running";
        patch.blockedInfo = null;
      }
      const merged = mergeSummaryFromEvent(this.state.sessions, sessionId, { status: "running" });
      patch.sessions = merged.sessions;
    } else if (event.type === "turn.blocked") {
      this.clearResumedMarker(sessionId);
      const data = event.data ?? {};
      const blocked: BlockedInfo = {
        code: typeof data.code === "string" ? data.code : "blocked",
        message: typeof data.message === "string" ? data.message : "",
        retryable: data.retryable !== false,
      };
      const blockedTurnId =
        typeof data.turn_id === "string" ? data.turn_id : event.turn_id ?? null;
      if (blocked.retryable) {
        if (isActive) {
          this.markBlockedTurnRunning(blockedTurnId);
          patch.sessionStatus = "running";
          patch.blockedInfo = null;
          patch.sessions = mergeSummaryFromEvent(this.state.sessions, sessionId, {
            status: "running",
          }).sessions;
          this.setResumedMarker(sessionId, {
            turnId: blockedTurnId,
            cursor: typeof patch.cursor === "number" ? patch.cursor : this.state.cursor,
          });
          this.scheduleAutoResume(sessionId);
        }
      } else {
        if (isActive) {
          patch.sessionStatus = "blocked";
          patch.blockedInfo = blocked;
        }
        const merged = mergeSummaryFromEvent(this.state.sessions, sessionId, {
          status: "blocked",
        });
        patch.sessions = merged.sessions;
      }
    } else if (event.type === "turn.ended") {
      this.clearAutoResume(sessionId);
      this.clearResumedMarker(sessionId);
      const data = event.data ?? {};
      const status =
        data.status === "canceled" || data.status === "failed" ? data.status : "completed";
      const turnId = typeof data.turn_id === "string" ? data.turn_id : event.turn_id ?? null;
      const lastTurn: LastTurnSummary | null = turnId ? { turnId, status } : null;
      const merged = mergeSummaryFromEvent(this.state.sessions, sessionId, {
        status: "idle",
        lastTurn,
      });
      patch.sessions = merged.sessions;
      if (isActive) {
        patch.sessionStatus = "idle";
        patch.blockedInfo = null;
        if (status === "completed" && merged.updated) {
          const marked = markSessionSeen(this.state.seenTurns, merged.updated);
          if (marked !== this.state.seenTurns) {
            saveSeenTurns(this.storage, marked);
            patch.seenTurns = marked;
          }
        }
      }
    }
    this.set(patch);
  }

  private cacheCurrentSession(): void {
    const active = this.state.active;
    if (active.mode !== "session" || !active.sessionId) return;
    if (!this.activeSessionCacheable || this.activeSessionEvents.length > MAX_CACHED_EVENTS) {
      return;
    }
    const model = this.timelineStore.getSnapshot().model;
    if (model.entries.length === 0 && this.activeSessionEvents.length === 0) return;
    const id = active.sessionId;
    this.sessionCache.delete(id);
    this.sessionCache.set(id, {
      events: [...this.activeSessionEvents],
      model,
      cursor: this.state.cursor,
      oldestCursor: this.oldestCursor,
      hasMoreHistory: this.state.hasMoreHistory,
      status: this.state.sessionStatus,
      activeMeta: this.state.activeMeta,
      blockedInfo: this.state.blockedInfo,
    });
    while (this.sessionCache.size > SESSION_CACHE_MAX) {
      const oldest = this.sessionCache.keys().next().value;
      if (oldest === undefined) break;
      this.sessionCache.delete(oldest);
    }
  }

  private recordActiveEvent(sessionId: string, event: TurnEvent): void {
    if (
      this.state.active.mode !== "session" ||
      this.state.active.sessionId !== sessionId ||
      !this.activeSessionCacheable
    ) {
      return;
    }
    const seq =
      typeof event.seq === "number" && Number.isFinite(event.seq)
        ? event.seq
        : null;
    const last = this.activeSessionEvents[this.activeSessionEvents.length - 1];
    const lastSeq =
      last && typeof last.seq === "number" && Number.isFinite(last.seq)
        ? last.seq
        : null;
    if (seq !== null && lastSeq !== null && seq <= lastSeq) return;
    if (this.activeSessionEvents.length >= MAX_CACHED_EVENTS) {
      this.activeSessionCacheable = false;
      this.activeSessionEvents = [];
      return;
    }
    this.activeSessionEvents.push(event);
  }

  private async refreshSelectedSession(
    id: string,
    epoch: number,
    cached: CachedSessionState,
  ): Promise<void> {
    try {
      const [detail, batch] = await Promise.all([
        this.api.getSession(id),
        this.api.getEvents(id, { after: cached.cursor }),
      ]);
      if (
        this.disposed ||
        epoch !== this.contextEpoch ||
        this.state.active.mode !== "session" ||
        this.state.active.sessionId !== id
      ) {
        return;
      }
      const events = batch.events ?? [];
      if (events.length > 0) {
        this.hiboAdapter.pushMany(events);
        this.hiboAdapter.flush();
        for (const event of events) this.recordActiveEvent(id, event);
      }
      const cursor = maxCursor(cached.cursor, batch);
      let status = detail.status;
      let blockedInfo = status === "blocked" ? this.latestBlockedInfo() : null;
      let shouldAutoResume = false;
      const marker = this.resumedTurns[id];
      if (marker) {
        if (!this.markerInvalidatedByEvents(id, events)) {
          if (status === "blocked") {
            this.markBlockedTurnRunning(marker.turnId);
            status = "running";
            blockedInfo = null;
            shouldAutoResume = true;
          } else if (status !== "unknown") {
            this.clearResumedMarker(id);
          }
        }
      } else if (status === "blocked" && blockedInfo?.retryable !== false) {
        const blockedTurnId = this.lastBlockedTurnId();
        this.markBlockedTurnRunning(blockedTurnId);
        this.setResumedMarker(id, { turnId: blockedTurnId, cursor });
        status = "running";
        blockedInfo = null;
        shouldAutoResume = true;
      }
      let sessions = mergeSummaryFromDetail(this.state.sessions, detail);
      if (status !== detail.status) {
        sessions = sessions.map((item) =>
          item.session.id === id ? { ...item, status } : item,
        );
      }
      const selected = sessions.find((item) => item.session.id === id);
      let seenTurns = this.state.seenTurns;
      if (selected) {
        const marked = markSessionSeen(seenTurns, selected);
        if (marked !== seenTurns) {
          seenTurns = marked;
          saveSeenTurns(this.storage, seenTurns);
        }
      }
      const hostUnavailable = detail.status === "unknown";
      if (hostUnavailable) this.clearConnectionTimer();
      this.set({
        active: {
          mode: "session",
          sessionId: id,
          cwd: detail.session.workingDirectory,
          workspaceId: detail.session.workspaceId,
        },
        activeMeta: detail.session,
        sessionStatus: status,
        blockedInfo,
        cursor,
        sessions,
        seenTurns,
        loadingSession: false,
        loadingOlder: false,
        historyError: false,
        hasMoreHistory: cached.hasMoreHistory,
        hostAvailable: hostUnavailable ? false : this.state.hostAvailable,
        hostMessage:
          hostUnavailable && !this.state.hostMessage
            ? "无法获取会话快照"
            : this.state.hostMessage,
        connectionStatus: hostUnavailable ? "disconnected" : this.state.connectionStatus,
      });
      this.ensureStream(id, epoch);
      if (shouldAutoResume) this.scheduleAutoResume(id);
    } catch (error) {
      if (
        this.disposed ||
        epoch !== this.contextEpoch ||
        this.state.active.mode !== "session" ||
        this.state.active.sessionId !== id
      ) {
        return;
      }
      if (isHostFailure(error)) this.markHostUnavailable(error.message);
      this.ensureStream(id, epoch);
    }
  }

  async selectSession(id: string): Promise<void> {
    const summary = this.state.sessions.find((item) => item.session.id === id);
    if (!summary) {
      this.showToast("会话不存在", "error");
      return;
    }
    if (summary.session.archived) {
      this.showToast("会话已归档，先取消归档再打开", "info");
      return;
    }
    this.hiboAdapter.flush();
    this.cacheCurrentSession();
    this.contextEpoch += 1;
    const epoch = this.contextEpoch;
    this.stopStream();
    this.pendingIdentity = null;
    this.oldestCursor = 0;
    saveActiveSession(this.storage, id);
    const cached = this.sessionCache.get(id);
    if (cached) {
      this.sessionCache.delete(id);
      this.sessionCache.set(id, cached);
      this.activeSessionEvents = [...cached.events];
      this.activeSessionCacheable = cached.events.length <= MAX_CACHED_EVENTS;
      this.oldestCursor = cached.oldestCursor;
      this.hiboAdapter.restore(cached.events, cached.model);
      this.set({
        active: {
          mode: "session",
          sessionId: id,
          cwd: (cached.activeMeta ?? summary.session).workingDirectory,
          workspaceId: (cached.activeMeta ?? summary.session).workspaceId,
        },
        activeMeta: cached.activeMeta ?? summary.session,
        sessionStatus:
          cached.status === "blocked" && this.resumedTurns[id]
            ? "running"
            : cached.status,
        blockedInfo: cached.blockedInfo,
        cursor: cached.cursor,
        loadingSession: false,
        loadingOlder: false,
        historyError: false,
        hasMoreHistory: cached.hasMoreHistory,
        submitting: false,
        attachments: [],
        composerText: "",
      });
      void this.refreshSelectedSession(id, epoch, cached);
      return;
    }
    this.activeSessionEvents = [];
    this.activeSessionCacheable = true;
    this.hiboAdapter.reset();
    this.set({
      active: {
        mode: "session",
        sessionId: id,
        cwd: summary.session.workingDirectory,
        workspaceId: summary.session.workspaceId,
      },
      activeMeta: summary.session,
      sessionStatus:
        summary.status === "blocked" && this.resumedTurns[id] ? "running" : summary.status,
      blockedInfo: null,
      cursor: 0,
      loadingSession: true,
      loadingOlder: false,
      historyError: false,
      hasMoreHistory: false,
      submitting: false,
      attachments: [],
      composerText: "",
    });
    try {
      const [detail, batch] = await Promise.all([
        this.api.getSession(id),
        this.api.getEventsPage(id, { limit: HISTORY_PAGE_SIZE }),
      ]);
      if (this.disposed || epoch !== this.contextEpoch) return;
      this.hiboAdapter.reset();
      this.hiboAdapter.pushMany(batch.events ?? []);
      this.hiboAdapter.flush();
      this.activeSessionEvents = [...(batch.events ?? [])];
      this.activeSessionCacheable =
        this.activeSessionEvents.length <= MAX_CACHED_EVENTS;
      const cursor = maxCursor(0, batch);
      const firstCursor = firstEventCursor(batch.events ?? []);
      this.oldestCursor = firstCursor ?? 0;
      let status = detail.status;
      let blockedInfo = status === "blocked" ? this.latestBlockedInfo() : null;
      let shouldAutoResume = false;
      const marker = this.resumedTurns[id];
      if (marker) {
        if (this.markerInvalidatedByEvents(id, batch.events ?? [])) {
          // A newer block/end/start event invalidates the local resume override.
        } else if (status === "blocked") {
          this.markBlockedTurnRunning(marker.turnId);
          status = "running";
          blockedInfo = null;
          shouldAutoResume = true;
        } else if (status !== "unknown") {
          this.clearResumedMarker(id);
        }
      } else if (status === "blocked" && blockedInfo?.retryable !== false) {
        const blockedTurnId = this.lastBlockedTurnId();
        this.markBlockedTurnRunning(blockedTurnId);
        this.setResumedMarker(id, {
          turnId: blockedTurnId,
          cursor,
        });
        status = "running";
        blockedInfo = null;
        shouldAutoResume = true;
      }
      let sessions = mergeSummaryFromDetail(this.state.sessions, detail);
      if (status !== detail.status) {
        sessions = sessions.map((item) =>
          item.session.id === id ? { ...item, status } : item,
        );
      }
      const selected = sessions.find((item) => item.session.id === id);
      let seenTurns = this.state.seenTurns;
      if (selected) {
        const marked = markSessionSeen(seenTurns, selected);
        if (marked !== seenTurns) {
          seenTurns = marked;
          saveSeenTurns(this.storage, seenTurns);
        }
      }
      const hostUnavailable = detail.status === "unknown";
      if (hostUnavailable) this.clearConnectionTimer();
      this.set({
        active: {
          mode: "session",
          sessionId: id,
          cwd: detail.session.workingDirectory,
          workspaceId: detail.session.workspaceId,
        },
        activeMeta: detail.session,
        sessionStatus: status,
        blockedInfo,
        cursor,
        sessions,
        seenTurns,
        loadingSession: false,
        loadingOlder: false,
        historyError: false,
        hasMoreHistory: Boolean(batch.hasMore),
        hostAvailable: hostUnavailable ? false : this.state.hostAvailable,
        hostMessage:
          hostUnavailable && !this.state.hostMessage
            ? "无法获取会话快照"
            : this.state.hostMessage,
        connectionStatus: hostUnavailable ? "disconnected" : this.state.connectionStatus,
      });
      this.ensureStream(id, epoch);
      if (shouldAutoResume) this.scheduleAutoResume(id);
    } catch (error) {
      if (this.disposed || epoch !== this.contextEpoch) return;
      if (isHostFailure(error)) {
        this.set({ loadingSession: false });
        this.markHostUnavailable(error.message);
        this.ensureStream(id, epoch);
      } else {
        this.set({ loadingSession: false });
        this.showToast(errorText(error), "error");
      }
    }
  }

  private clearAutoResume(sessionId: string): void {
    const timer = this.autoResumeTimers.get(sessionId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.autoResumeTimers.delete(sessionId);
    }
    this.autoResumeAttempts.delete(sessionId);
  }

  private scheduleAutoResume(sessionId: string): void {
    if (this.disposed || this.autoResumeTimers.has(sessionId)) return;
    const attempts = (this.autoResumeAttempts.get(sessionId) ?? 0) + 1;
    this.autoResumeAttempts.set(sessionId, attempts);
    const delay = Math.min(500 * 2 ** Math.min(attempts - 1, 5), 15_000);
    const timer = setTimeout(() => {
      this.autoResumeTimers.delete(sessionId);
      void this.autoResume(sessionId);
    }, delay);
    this.autoResumeTimers.set(sessionId, timer);
  }

  private async autoResume(sessionId: string): Promise<void> {
    if (this.disposed) return;
    try {
      const result = await this.api.resumeSession(sessionId);
      if (this.disposed) return;
      if (result?.accepted === false) {
        void this.refreshSessions();
        return;
      }
    } catch (error) {
      if (this.disposed) return;
      if (isHostFailure(error)) this.markHostUnavailable(error.message);
      this.scheduleAutoResume(sessionId);
      return;
    }
    const merged = mergeSummaryFromEvent(this.state.sessions, sessionId, { status: "running" });
    this.set({ sessions: merged.sessions });
    if (this.state.active.mode === "session" && this.state.active.sessionId === sessionId) {
      this.ensureStream(sessionId, this.contextEpoch);
    }
  }

  async loadOlderHistory(): Promise<void> {
    if (
      this.state.loadingSession ||
      this.state.loadingOlder ||
      !this.state.hasMoreHistory ||
      this.state.active.mode !== "session"
    ) {
      return;
    }
    const sessionId = this.state.active.sessionId;
    if (!sessionId) return;
    if (this.oldestCursor <= 1) {
      this.set({ hasMoreHistory: false });
      return;
    }
    const epoch = this.contextEpoch;
    const before = this.oldestCursor;
    this.set({ loadingOlder: true, historyError: false });
    try {
      const page = await this.api.getEventsPage(sessionId, {
        before,
        limit: HISTORY_PAGE_SIZE,
      });
      if (
        this.disposed ||
        epoch !== this.contextEpoch ||
        this.state.active.mode !== "session" ||
        this.state.active.sessionId !== sessionId
      ) {
        return;
      }
      const olderEvents = page.events ?? [];
      if (olderEvents.length > 0) {
        const knownSeqs = new Set(
          this.activeSessionEvents
            .map((event) => (typeof event.seq === "number" ? event.seq : null))
            .filter((seq): seq is number => seq !== null),
        );
        const fresh = olderEvents.filter(
          (event) => typeof event.seq !== "number" || !knownSeqs.has(event.seq),
        );
        if (fresh.length > 0) {
          this.activeSessionEvents = [...fresh, ...this.activeSessionEvents];
          if (this.activeSessionEvents.length > MAX_CACHED_EVENTS) {
            this.activeSessionCacheable = false;
            this.activeSessionEvents = [];
          }
        }
      }
      const olderAdapter = createHiboAdapter();
      try {
        olderAdapter.pushMany(page.events ?? []);
        olderAdapter.flush();
        const olderEntries = olderAdapter.snapshot().entries;
        const existing = new Set(
          this.timelineStore.getSnapshot().model.entries.map(entryKey),
        );
        const prepend = olderEntries.filter((entry) => !existing.has(entryKey(entry)));
        if (prepend.length > 0) {
          const current = this.timelineStore.getSnapshot().model.entries;
          this.timelineStore.setEntries([...prepend, ...current]);
        }
      } finally {
        olderAdapter.dispose();
      }
      const firstCursor = firstEventCursor(page.events ?? []);
      this.oldestCursor = firstCursor ?? this.oldestCursor;
      this.set({
        loadingOlder: false,
        historyError: false,
        hasMoreHistory: Boolean(page.hasMore),
      });
    } catch (error) {
      if (this.disposed) return;
      if (epoch === this.contextEpoch) {
        this.set({ loadingOlder: false, historyError: true });
        this.showToast(errorText(error), "error");
      }
    }
  }

  async refreshSessions(): Promise<void> {
    if (this.refreshInFlight || this.disposed) return;
    this.refreshInFlight = true;
    const previousIds = new Set(this.state.sessions.map((item) => item.session.id));
    try {
      let [sessions, workspaces] = await Promise.all([
        this.api.listSessions(),
        this.api.listWorkspaces(),
      ]);
      if (this.disposed) return;
      const activeId =
        this.state.active.mode === "session" && this.state.active.sessionId
          ? this.state.active.sessionId
          : null;
      if (activeId && !sessions.some((item) => item.session.id === activeId)) {
        const currentActive = this.state.sessions.find((item) => item.session.id === activeId);
        if (currentActive && !previousIds.has(activeId)) {
          sessions = [currentActive, ...sessions];
        }
      }
      this.syncResumedMarkers(sessions);
      this.clearStaleResumedMarkers(sessions);
      const pruned = pruneSeenTurns(this.state.seenTurns, sessions);
      const patch: Partial<AppState> = { sessions, workspaces };
      if (pruned !== this.state.seenTurns) {
        patch.seenTurns = pruned;
        saveSeenTurns(this.storage, pruned);
      }
      if (this.state.active.mode === "draft") {
        const draftWorkspaceId = this.state.active.workspaceId;
        if (draftWorkspaceId) {
          const workspace = workspaces.find((item) => item.id === draftWorkspaceId);
          if (!workspace) {
            this.set(patch);
            this.startNewDraft(this.defaultCwd(), { focus: false });
            this.showToast("当前工作区已删除", "info");
            return;
          }
          if (workspace.path !== this.state.active.cwd) {
            patch.active = {
              ...this.state.active,
              cwd: workspace.path,
              workspaceId: workspace.id,
            };
          }
        } else if (this.state.active.cwd) {
          const workspace = workspaces.find(
            (item) => pathKey(item.path) === pathKey(this.state.active.cwd),
          );
          if (!workspace) {
            this.set(patch);
            this.startNewDraft(this.defaultCwd(), { focus: false });
            this.showToast("当前工作区已删除", "info");
            return;
          }
          patch.active = {
            ...this.state.active,
            cwd: workspace.path,
            workspaceId: workspace.id,
          };
        }
      }
      let ensureStreamId: string | null = null;
      if (activeId) {
        let summary = sessions.find((item) => item.session.id === activeId);
        if (summary?.session.archived) {
          this.set(patch);
          this.startNewDraft(this.defaultCwd(), { focus: false });
          this.showToast("当前会话已归档", "info");
          return;
        }
        if (!summary) {
          if (previousIds.has(activeId)) {
            this.set(patch);
            this.startNewDraft(this.defaultCwd(), { focus: false });
            this.showToast("当前会话已不存在", "info");
            return;
          }
        } else {
          const activeMeta = this.state.activeMeta;
          if (
            summary.session.title !== activeMeta?.title ||
            summary.session.workingDirectory !== activeMeta?.workingDirectory ||
            summary.session.workspaceId !== activeMeta?.workspaceId
          ) {
            patch.activeMeta = summary.session;
            patch.active = {
              mode: "session",
              sessionId: activeId,
              cwd: summary.session.workingDirectory,
              workspaceId: summary.session.workspaceId,
            };
          }
          const marker = this.resumedTurns[activeId];
          let status = summary.status;
          if (marker) {
            if (status === "blocked") {
              status = "running";
              const nextSummary = { ...summary, status };
              summary = nextSummary;
              sessions = sessions.map((item) =>
                item.session.id === activeId ? nextSummary : item,
              );
              patch.sessions = sessions;
            } else if (status !== "unknown") {
              this.clearResumedMarker(activeId);
            }
          }
          if (status !== this.state.sessionStatus) {
            patch.sessionStatus = status;
          }
          if (status !== "blocked") {
            patch.blockedInfo = null;
          } else if (!this.state.blockedInfo) {
            patch.blockedInfo = this.latestBlockedInfo();
          }
          if (
            summary.status !== "running" &&
            summary.status !== "blocked" &&
            summary.lastTurn?.status === "completed"
          ) {
            const marked = markSessionSeen(patch.seenTurns ?? this.state.seenTurns, summary);
            if (marked !== (patch.seenTurns ?? this.state.seenTurns)) {
              patch.seenTurns = marked;
              saveSeenTurns(this.storage, marked);
            }
          }
          if (status === "running" || status === "blocked") {
            ensureStreamId = activeId;
          }
        }
      }
      this.set(patch);
      if (ensureStreamId) this.ensureStream(ensureStreamId, this.contextEpoch);
    } catch (error) {
      if (this.disposed) return;
      if (isHostFailure(error)) {
        this.markHostUnavailable(error.message);
      }
    } finally {
      this.refreshInFlight = false;
    }
  }

  async refreshInfo(): Promise<void> {
    if (this.infoInFlight || this.disposed) return;
    this.infoInFlight = true;
    try {
      const info = await this.api.getInfo();
      if (this.disposed) return;
      const changed = this.applyInfo(info);
      if (changed && this.state.hostAvailable) {
        await this.refreshSessions();
        if (this.state.active.mode === "session" && this.state.active.sessionId) {
          this.ensureStream(this.state.active.sessionId, this.contextEpoch);
        }
      }
    } catch (error) {
      if (this.disposed) return;
      if (isHostFailure(error)) {
        this.markHostUnavailable(error.message);
      }
    } finally {
      this.infoInFlight = false;
    }
  }

  async resyncActiveSession(epoch: number): Promise<void> {
    if (this.state.active.mode !== "session" || !this.state.active.sessionId) return;
    const id = this.state.active.sessionId;
    try {
      const batch = await this.api.getEvents(id, { after: this.state.cursor });
      if (this.disposed || epoch !== this.contextEpoch) return;
      this.hiboAdapter.flush();
      this.hiboAdapter.clearStreaming();
      this.hiboAdapter.pushMany(batch.events ?? []);
      this.hiboAdapter.flush();
      for (const event of batch.events ?? []) this.recordActiveEvent(id, event);
      const cursor = maxCursor(this.state.cursor, batch);
      const detail = await this.api.getSession(id);
      if (this.disposed || epoch !== this.contextEpoch) return;
      let status = detail.status;
      let blockedInfo = status === "blocked" ? this.latestBlockedInfo() : null;
      const marker = this.resumedTurns[id];
      if (marker) {
        if (this.markerInvalidatedByEvents(id, batch.events ?? [])) {
          // A newer block/end/start event invalidates the local resume override.
        } else if (status === "blocked") {
          this.markBlockedTurnRunning(marker.turnId);
          status = "running";
          blockedInfo = null;
        } else if (status !== "unknown") {
          this.clearResumedMarker(id);
        }
      }
      let sessions = mergeSummaryFromDetail(this.state.sessions, detail);
      if (status !== detail.status) {
        sessions = sessions.map((item) =>
          item.session.id === id ? { ...item, status } : item,
        );
      }
      this.set({
        activeMeta: detail.session,
        active: {
          mode: "session",
          sessionId: id,
          cwd: detail.session.workingDirectory,
          workspaceId: detail.session.workspaceId,
        },
        sessionStatus: status,
        blockedInfo,
        cursor,
        sessions,
      });
      this.ensureStream(id, epoch);
    } catch (error) {
      if (this.disposed || epoch !== this.contextEpoch) return;
      if (isHostFailure(error)) {
        this.markHostUnavailable(error.message);
        this.ensureStream(id, epoch);
      } else {
        this.showToast(errorText(error), "error");
      }
    }
  }

  async loadAttachment(artifact: string): Promise<Blob> {
    return this.api.getAttachmentContent(artifact);
  }

  async openAttachment(artifact: string): Promise<void> {
    try {
      await this.api.openAttachment(artifact);
    } catch (error) {
      this.showToast(errorText(error), "error");
    }
  }

  private activeSessionId(): string | null {
    return this.state.active.mode === "session" ? this.state.active.sessionId : null;
  }

  async resolveDeliverableUrl(filePath: string): Promise<string> {
    const sessionId = this.activeSessionId();
    if (!sessionId || !filePath.trim()) return "";
    try {
      const preview = await this.api.createFilePreview(sessionId, filePath);
      return preview.url;
    } catch {
      return "";
    }
  }

  async resolveFileLink(
    href: string,
  ): Promise<{ url: string; title?: string; path?: string } | null> {
    const sessionId = this.activeSessionId();
    if (!sessionId) return null;
    let target = href.trim();
    if (!target) return null;
    if (/^preview:\/\//i.test(target)) {
      target = target.slice("preview://".length);
    } else if (/^file:\/\//i.test(target)) {
      try {
        target = decodeURIComponent(new URL(target).pathname).replace(/^\/([A-Za-z]:)/, "$1");
      } catch {
        return null;
      }
    } else if (/^[a-z][a-z0-9+.-]*:/i.test(target)) {
      return null;
    }
    target = target.replace(/[?#].*$/, "");
    try {
      target = decodeURIComponent(target);
    } catch {
      // Keep the original link when URI decoding fails.
    }
    if (!target.trim()) return null;
    try {
      const preview = await this.api.createFilePreview(sessionId, target);
      return { url: preview.url, title: preview.name, path: preview.path };
    } catch {
      return null;
    }
  }

  showFileLinkError(href: string): void {
    this.showToast(`无法打开文件链接：${href}`, "error");
  }

  resolveDeliverableIcon(filePath: string): Promise<string | null> {
    const sessionId = this.activeSessionId();
    if (!sessionId || !filePath.trim()) return Promise.resolve(null);
    const key = `${sessionId}\n${filePath}`;
    const cached = this.deliverableIconCache.get(key);
    if (cached) return cached;
    const pending = this.api
      .getSessionFileIcon(sessionId, filePath)
      .then((result) => result.icon ?? null)
      .catch(() => null);
    this.deliverableIconCache.set(key, pending);
    return pending;
  }

  async openDeliverableWithDefaultApp(filePath: string): Promise<void> {
    await this.openSessionFile(filePath, "default");
  }

  async revealDeliverable(filePath: string): Promise<void> {
    await this.openSessionFile(filePath, "reveal");
  }

  async openDeliverableWithOtherApp(filePath: string): Promise<void> {
    await this.openSessionFile(filePath, "openWith");
  }

  private async openSessionFile(
    filePath: string,
    mode: "default" | "reveal" | "openWith",
  ): Promise<void> {
    const sessionId = this.activeSessionId();
    if (!sessionId) return;
    try {
      await this.api.openSessionFile(sessionId, filePath, mode);
    } catch (error) {
      this.showToast(errorText(error), "error");
    }
  }

  async openDeliverableInBrowser(filePath: string): Promise<void> {
    const sessionId = this.activeSessionId();
    if (!sessionId) return;
    try {
      const preview = await this.api.createFilePreview(sessionId, filePath);
      const url = new URL(preview.url, window.location.origin).toString();
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (error) {
      this.showToast(errorText(error), "error");
    }
  }

  async downloadDeliverable(filePath: string, fileName: string): Promise<void> {
    const sessionId = this.activeSessionId();
    if (!sessionId) return;
    try {
      const preview = await this.api.createFilePreview(sessionId, filePath);
      const url = new URL(preview.url, window.location.origin).toString();
      const response = await fetch(url);
      if (!response.ok) throw new Error("下载失败");
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = fileName || preview.name;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (error) {
      this.showToast(errorText(error), "error");
    }
  }

  private clientIdFor(sessionId: string, text: string, attachmentIds: string[]): string {
    const key = `${sessionId}\u0000${text}\u0000${attachmentIds.join(",")}`;
    if (this.pendingIdentity?.key === key) return this.pendingIdentity.clientId;
    const clientId = crypto.randomUUID();
    this.pendingIdentity = { key, clientId };
    return clientId;
  }

  async submitMessage(): Promise<void> {
    if (this.state.submitting || this.disposed) return;
    if (this.state.sessionStatus === "blocked") return;
    if (!this.state.hostAvailable) {
      this.showToast("hibo Host 不可用，先重启 Host", "error");
      return;
    }
    const text = this.state.composerText;
    const ready = this.state.attachments.filter((item) => item.status === "ready");
    if (this.state.attachments.some((item) => item.status === "uploading")) {
      this.showToast("请等待附件上传完成", "info");
      return;
    }
    if (this.state.attachments.some((item) => item.status === "error")) {
      this.showToast("请先移除上传失败的附件", "error");
      return;
    }
    if (!text.trim() && ready.length === 0) return;
    const epoch = this.contextEpoch;
    this.set({ submitting: true });
    try {
      let sessionId = this.state.active.sessionId;
      if (this.state.active.mode === "draft") {
        const cwd = this.state.active.cwd;
        const workspace =
          this.state.workspaces.find((item) => item.id === this.state.active.workspaceId) ??
          this.state.workspaces.find((item) => pathKey(item.path) === pathKey(cwd));
        const meta = await this.api.createSession({
          ...(workspace ? { workspaceId: workspace.id } : { cwd }),
          title: autoTitle(text, ready),
        });
        if (this.disposed) return;
        const sessions = this.state.sessions.some((item) => item.session.id === meta.id)
          ? this.state.sessions
          : [{ session: meta, status: "idle" as const, lastTurn: null }, ...this.state.sessions];
        if (epoch !== this.contextEpoch) {
          this.set({ sessions });
          return;
        }
        saveActiveSession(this.storage, meta.id);
        this.hiboAdapter.reset();
        this.set({
          sessions,
          active: {
            mode: "session",
            sessionId: meta.id,
            cwd: meta.workingDirectory,
            workspaceId: meta.workspaceId,
          },
          activeMeta: meta,
          sessionStatus: "idle",
          blockedInfo: null,
          cursor: 0,
          loadingSession: false,
          loadingOlder: false,
          historyError: false,
          hasMoreHistory: false,
        });
        sessionId = meta.id;
        this.ensureStream(sessionId, epoch);
      }
      if (!sessionId) throw new Error("无法创建会话");
      const attachmentIds = ready.map((item) => item.attachmentId).filter((item): item is string => Boolean(item));
      const clientId = this.clientIdFor(sessionId, text, attachmentIds);
      await this.api.submitMessage(sessionId, {
        clientId,
        text,
        attachmentIds,
        delivery: "steer",
      });
      if (this.disposed || epoch !== this.contextEpoch) return;
      this.pendingIdentity = null;
      const merged = mergeSummaryFromEvent(this.state.sessions, sessionId, { status: "running" });
      this.set({
        sessions: merged.sessions,
        sessionStatus: "running",
        blockedInfo: null,
        submitting: false,
        composerText: "",
        attachments: [],
      });
      this.ensureStream(sessionId, epoch);
    } catch (error) {
      if (this.disposed || epoch !== this.contextEpoch) return;
      this.set({ submitting: false });
      this.showToast(errorText(error), "error");
      if (isHostFailure(error)) {
        this.markHostUnavailable(error.message);
      }
    }
  }

  async stopActive(): Promise<void> {
    if (this.state.active.mode !== "session" || !this.state.active.sessionId) return;
    const sessionId = this.state.active.sessionId;
    this.clearAutoResume(sessionId);
    this.clearResumedMarker(sessionId);
    try {
      await this.api.cancelSession(sessionId);
    } catch (error) {
      this.showToast(errorText(error), "error");
    }
  }

  async resumeBlocked(): Promise<void> {
    if (this.state.active.mode !== "session" || !this.state.active.sessionId) return;
    const sessionId = this.state.active.sessionId;
    const epoch = this.contextEpoch;
    const resumeCursor = this.state.cursor;
    const blockedTurnId = this.lastBlockedTurnId();
    try {
      const result = await this.api.resumeSession(sessionId);
      if (this.disposed) return;
      if (result?.accepted === false) {
        this.showToast("hibo 未接受重试", "error");
        return;
      }
      this.setResumedMarker(sessionId, {
        turnId: blockedTurnId,
        cursor: resumeCursor,
      });
      const merged = mergeSummaryFromEvent(this.state.sessions, sessionId, { status: "running" });
      const isCurrent =
        epoch === this.contextEpoch &&
        this.state.active.mode === "session" &&
        this.state.active.sessionId === sessionId;
      if (!isCurrent) {
        this.set({ sessions: merged.sessions });
        return;
      }
      this.markBlockedTurnRunning(blockedTurnId);
      this.set({
        sessions: merged.sessions,
        sessionStatus: "running",
        blockedInfo: null,
      });
    } catch (error) {
      if (this.disposed) return;
      this.showToast(errorText(error), "error");
    }
  }

  private updateAttachment(localId: string, patch: Partial<AttachmentDraft>): void {
    this.set({
      attachments: this.state.attachments.map((item) =>
        item.localId === localId ? { ...item, ...patch } : item,
      ),
    });
  }

  addAttachments(files: File[]): void {
    if (this.disposed) return;
    const epoch = this.contextEpoch;
    for (const file of files) {
      const localId = crypto.randomUUID();
      const item: AttachmentDraft = {
        localId,
        name: file.name || "attachment",
        size: file.size,
        mediaType: file.type || "application/octet-stream",
        status: "uploading",
        attachmentId: null,
        error: null,
      };
      this.set({ attachments: [...this.state.attachments, item] });
      void this.api
        .uploadAttachment(file)
        .then((record) => {
          if (this.disposed || epoch !== this.contextEpoch) return;
          this.updateAttachment(localId, {
            status: "ready",
            attachmentId: record.id,
            size: typeof record.size === "number" ? record.size : item.size,
          });
        })
        .catch((error) => {
          if (this.disposed || epoch !== this.contextEpoch) return;
          this.updateAttachment(localId, { status: "error", error: errorText(error) });
          this.showToast(`附件上传失败：${errorText(error)}`, "error");
        });
    }
  }

  removeAttachment(localId: string): void {
    this.set({ attachments: this.state.attachments.filter((item) => item.localId !== localId) });
  }

  async renameSession(id: string): Promise<void> {
    const summary = this.state.sessions.find((item) => item.session.id === id);
    if (!summary) return;
    const title = await this.askPrompt({
      title: "重命名会话",
      label: "标题",
      value: summary.session.title,
      confirmLabel: "保存",
      validate(value) {
        if (!value) return "标题不能为空";
        if (Array.from(value).length > 200) return "标题不能超过 200 个字符";
        return null;
      },
    });
    if (!title || title === summary.session.title || this.disposed) return;
    try {
      const meta = await this.api.updateSession(id, { title });
      if (this.disposed) return;
      const sessions = this.state.sessions.map((item) =>
        item.session.id === id ? { ...item, session: meta } : item,
      );
      const patch: Partial<AppState> = { sessions };
      if (this.state.active.mode === "session" && this.state.active.sessionId === id) {
        patch.activeMeta = meta;
        patch.active = {
          mode: "session",
          sessionId: id,
          cwd: meta.workingDirectory,
          workspaceId: meta.workspaceId,
        };
      }
      this.set(patch);
    } catch (error) {
      this.showToast(errorText(error), "error");
    }
  }

  async deleteSession(id: string): Promise<void> {
    const summary = this.state.sessions.find((item) => item.session.id === id);
    if (!summary) return;
    const confirmed = await this.askConfirm({
      title: "删除会话",
      message: `删除「${summary.session.title}」？\n\n将立即终止运行中的 Turn，并清理该会话的执行数据。共享记忆和工作目录文件不会删除。`,
      confirmLabel: "删除",
      cancelLabel: "取消",
      danger: true,
    });
    if (!confirmed || this.disposed) return;
    try {
      await this.api.deleteSession(id);
      if (this.disposed) return;
      const sessions = this.state.sessions.filter((item) => item.session.id !== id);
      const seenTurns = pruneSeenTurns(this.state.seenTurns, sessions);
      saveSeenTurns(this.storage, seenTurns);
      this.syncResumedMarkers(sessions);
      if (this.state.active.mode === "session" && this.state.active.sessionId === id) {
        this.set({ sessions, seenTurns });
        this.startNewDraft(this.defaultCwd(), { focus: false });
        this.sessionCache.delete(id);
      } else {
        this.set({ sessions, seenTurns });
        this.sessionCache.delete(id);
      }
      this.showToast("会话已删除", "success");
    } catch (error) {
      this.showToast(errorText(error), "error");
    }
  }

  async setSessionArchived(id: string, archived: boolean): Promise<void> {
    try {
      const meta = await this.api.updateSession(id, { archived });
      if (this.disposed) return;
      const sessions = this.state.sessions.map((item) =>
        item.session.id === id ? { ...item, session: meta } : item,
      );
      this.set({ sessions });
      if (archived && this.state.active.mode === "session" && this.state.active.sessionId === id) {
        this.startNewDraft(this.defaultCwd(), { focus: false });
        this.sessionCache.delete(id);
      }
    } catch (error) {
      this.showToast(errorText(error), "error");
    }
  }

  async archiveSession(id: string): Promise<void> {
    await this.setSessionArchived(id, true);
  }

  async unarchiveSession(id: string): Promise<void> {
    await this.setSessionArchived(id, false);
  }

  openAddWorkspace(): void {
    this.set({ addWorkspaceOpen: true });
  }

  closeAddWorkspace(): void {
    this.set({ addWorkspaceOpen: false });
  }

  async browseDirectories(path?: string): Promise<DirectoryListing> {
    return this.api.listDirectories(path);
  }

  async createWorkspace(input: { path: string; name?: string }): Promise<void> {
    const workspace = await this.api.createWorkspace(input);
    if (this.disposed) return;
    const exists = this.state.workspaces.some((item) => item.id === workspace.id);
    this.set({
      workspaces: exists
        ? this.state.workspaces.map((item) => (item.id === workspace.id ? workspace : item))
        : [workspace, ...this.state.workspaces],
      addWorkspaceOpen: false,
    });
  }

  async renameWorkspace(id: string): Promise<void> {
    const workspace = this.state.workspaces.find((item) => item.id === id);
    if (!workspace) return;
    const fallback = workspaceDisplayLabel("", workspace.path);
    const name = await this.askPrompt({
      title: "重命名工作区",
      label: "名称",
      value: workspace.name,
      placeholder: fallback,
      hint: "留空则使用目录名。",
      confirmLabel: "保存",
      validate(value) {
        if (Array.from(value).length > 100) return "名称不能超过 100 个字符";
        return null;
      },
    });
    if (name === null || name === workspace.name || this.disposed) return;
    try {
      const updated = await this.api.updateWorkspace(id, { name });
      if (this.disposed) return;
      this.set({
        workspaces: this.state.workspaces.map((item) =>
          item.id === id ? updated : item,
        ),
      });
    } catch (error) {
      this.showToast(errorText(error), "error");
    }
  }

  async deleteWorkspace(id: string): Promise<void> {
    const workspace = this.state.workspaces.find((item) => item.id === id);
    if (!workspace || id === "default") return;
    const count = this.state.sessions.filter(
      (item) => item.session.workspaceId === id,
    ).length;
    const label = workspaceDisplayLabel(workspace.name, workspace.path);
    const confirmed = await this.askConfirm({
      title: "删除工作区",
      message:
        count > 0
          ? `删除工作区「${label}」？\n\n将立即终止并清理其中 ${count} 个会话的执行数据。共享记忆和工作目录文件不会删除。`
          : `删除工作区「${label}」？`,
      confirmLabel: "删除",
      cancelLabel: "取消",
      danger: true,
    });
    if (!confirmed || this.disposed) return;
    try {
      await this.api.deleteWorkspace(id);
      if (this.disposed) return;
      const hadActive =
        (this.state.active.mode === "session" &&
          this.state.activeMeta?.workspaceId === id) ||
        (this.state.active.mode === "draft" &&
          this.state.active.workspaceId === id);
      const sessions = this.state.sessions.filter(
        (item) => item.session.workspaceId !== id,
      );
      const seenTurns = pruneSeenTurns(this.state.seenTurns, sessions);
      saveSeenTurns(this.storage, seenTurns);
      this.syncResumedMarkers(sessions);
      const workspaces = this.state.workspaces.filter((item) => item.id !== id);
      this.set({ sessions, seenTurns, workspaces });
      if (hadActive) this.startNewDraft(this.defaultCwd(), { focus: false });
      this.showToast("工作区已删除", "success");
    } catch (error) {
      this.showToast(errorText(error), "error");
      void this.refreshSessions();
    }
  }

  async reorderWorkspaces(ids: string[]): Promise<void> {
    const byId = new Map(this.state.workspaces.map((item) => [item.id, item]));
    const next = ids.map((id) => byId.get(id)).filter((item): item is WorkspaceMeta => Boolean(item));
    if (next.length !== this.state.workspaces.length) return;
    this.set({ workspaces: next });
    try {
      const updated = await this.api.reorderWorkspaces(ids);
      if (this.disposed) return;
      if (updated.length > 0) this.set({ workspaces: updated });
    } catch (error) {
      this.showToast(errorText(error), "error");
      void this.refreshSessions();
    }
  }

  openSettings(): void {
    this.set({ settingsOpen: true, modelConfigLoading: true, modelConfigError: null });
    void this.loadModelConfig();
  }

  closeSettings(): void {
    this.set({ settingsOpen: false });
  }

  async loadModelConfig(): Promise<void> {
    if (this.modelConfigInFlight) return;
    this.modelConfigInFlight = true;
    this.set({ modelConfigLoading: true, modelConfigError: null });
    try {
      const modelConfig = await this.api.getModelConfig();
      if (this.disposed) return;
      this.set({
        modelConfig,
        modelConfigLoading: false,
        modelSetupRequired: needsModelSetup(modelConfig),
      });
    } catch (error) {
      if (this.disposed) return;
      this.set({
        modelConfigLoading: false,
        modelConfigError: errorText(error),
      });
    } finally {
      this.modelConfigInFlight = false;
    }
  }

  async switchModel(model: string): Promise<{ ok: boolean; error?: string }> {
    const current = this.state.modelConfig;
    if (!current) return { ok: false, error: "模型尚未配置" };
    if (current.model === model) return { ok: true };
    const result = await this.saveModelConfig({
      provider: current.provider,
      baseUrl: current.baseUrl,
      model,
    });
    if (result.ok) this.showToast(`已切换到 ${model}`, "success");
    return result;
  }

  async switchThinking(thinking: ThinkingLevel): Promise<{ ok: boolean; error?: string }> {
    const current = this.state.modelConfig;
    if (!current) return { ok: false, error: "模型尚未配置" };
    if (current.thinking === thinking) return { ok: true };
    return this.saveModelConfig({
      provider: current.provider,
      baseUrl: current.baseUrl,
      model: current.model,
      thinking,
    });
  }

  async discoverModels(
    input: DiscoverModelsRequest,
  ): Promise<{ ok: boolean; models: ModelOption[]; error?: string }> {
    try {
      const models = await this.api.discoverModels(input);
      return { ok: true, models };
    } catch (error) {
      return { ok: false, models: [], error: errorText(error) };
    }
  }

  async saveModelConfig(
    input: UpdateModelConfigRequest,
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      const result = await this.api.updateModelConfig(input);
      if (this.disposed) return { ok: false, error: "页面已关闭" };
      this.applyInfo(result.info);
      this.set({
        modelConfig: result.modelConfig,
        modelConfigError: null,
        modelSetupRequired: needsModelSetup(result.modelConfig),
      });
      return { ok: true };
    } catch (error) {
      const message = errorText(error);
      if (
        error instanceof ApiError &&
        (error.code === "host_unavailable" ||
          error.code === "timeout" ||
          error.code === "network_error")
      ) {
        const [modelConfig, info] = await Promise.all([
          this.api.getModelConfig().catch(() => null),
          this.api.getInfo().catch(() => null),
        ]);
        if (this.disposed) return { ok: false, error: message };
        if (modelConfig) {
          this.set({
            modelConfig,
            modelConfigError: null,
            modelSetupRequired: needsModelSetup(modelConfig),
          });
        }
        if (info) this.applyInfo(info);
      }
      return { ok: false, error: message };
    }
  }

  private startPolling(): void {
    this.stopPolling();
    this.pollTimer = setInterval(() => {
      if (!document.hidden) void this.refreshSessions();
    }, 3000);
    this.infoTimer = setInterval(() => {
      if (!document.hidden) void this.refreshInfo();
    }, 8000);
    document.addEventListener("visibilitychange", this.visibilityHandler);
  }

  private stopPolling(): void {
    if (this.pollTimer !== null) clearInterval(this.pollTimer);
    if (this.infoTimer !== null) clearInterval(this.infoTimer);
    this.pollTimer = null;
    this.infoTimer = null;
    document.removeEventListener("visibilitychange", this.visibilityHandler);
  }

  async init(): Promise<void> {
    if (this.initializing) return;
    this.initializing = true;
    const storedSeen = loadSeenTurns(this.storage);
    const storedResumed = loadResumedTurns(this.storage);
    try {
      const modelConfigResult = this.api.getModelConfig().then(
        (modelConfig) => ({ modelConfig, error: null }),
        (error: unknown) => ({ modelConfig: null, error: errorText(error) }),
      );
      const [info, sessions, workspaces, skills, modelConfigState] = await Promise.all([
        this.api.getInfo(),
        this.api.listSessions(),
        this.api.listWorkspaces(),
        this.api.listSkills().catch(() => []),
        modelConfigResult,
      ]);
      if (this.disposed) return;
      const running = info?.host?.status === "running";
      const seenTurns =
        storedSeen === null ? {} : pruneSeenTurns(storedSeen, sessions);
      saveSeenTurns(this.storage, seenTurns);
      this.resumedTurns = pruneResumedTurns(storedResumed, sessions);
      saveResumedTurns(this.storage, this.resumedTurns);
      const setupRequired =
        modelConfigState.error === null && needsModelSetup(modelConfigState.modelConfig);
      this.set({
        info,
        hostAvailable: running,
        hostMessage: running ? "" : info?.host?.message ?? "无法连接 hibo Host",
        connectionStatus: running ? "connected" : "disconnected",
        sessions,
        workspaces,
        skills,
        seenTurns,
        modelConfig: modelConfigState.modelConfig,
        modelConfigError: modelConfigState.error,
        modelConfigLoading: false,
        modelSetupRequired: setupRequired,
        settingsOpen: setupRequired,
      });
      const savedId = loadActiveSession(this.storage);
      if (
        savedId &&
        sessions.some((item) => item.session.id === savedId && !item.session.archived)
      ) {
        await this.selectSession(savedId);
      } else {
        this.startNewDraft(this.defaultCwd(), { focus: false });
      }
      if (this.disposed) return;
      this.set({ ready: true });
      this.startPolling();
    } catch (error) {
      this.set({ fatalError: errorText(error), ready: true });
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.contextEpoch += 1;
    this.hiboAdapter.dispose();
    this.timelineStore.dispose();
    this.stopStream();
    this.stopPolling();
    this.clearConnectionTimer();
    for (const timer of this.toastTimers.values()) clearTimeout(timer);
    this.toastTimers.clear();
    for (const timer of this.autoResumeTimers.values()) clearTimeout(timer);
    this.autoResumeTimers.clear();
    this.autoResumeAttempts.clear();
    if (this.dialogResolver) {
      const resolver = this.dialogResolver;
      this.dialogResolver = null;
      resolver(null);
    }
    this.listeners.clear();
  }
}

export type { PromptOptions, ConfirmOptions };
