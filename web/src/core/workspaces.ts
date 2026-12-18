import type { LastTurnSummary, SessionSummary, WorkspaceMeta } from "../types.ts";
import { normalizePath, pathKey, workspaceDisplayLabel } from "./format.ts";

export const SEEN_TURNS_KEY = "hips.seenTurns.v1";
export const ACTIVE_SESSION_KEY = "hips.activeSession.v1";
export const RESUMED_TURNS_KEY = "hips.resumedTurns.v1";

export interface ResumedTurnMarker {
  turnId: string | null;
  cursor: number;
}

export type ResumedTurnMarkers = Record<string, ResumedTurnMarker>;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface Workspace {
  id: string;
  key: string;
  path: string;
  name: string;
  label: string;
  createdAt: string;
  sessions: SessionSummary[];
  archivedSessions: SessionSummary[];
  order: number;
  isDefault: boolean;
}

export type WorkspaceIndicatorState = "idle" | "running" | "needs_user" | "completed";
export type SessionIndicator = "idle" | "running" | "needs_user" | "completed" | "unknown";

export type SeenTurns = Record<string, string>;

export function loadSeenTurns(storage: StorageLike): SeenTurns | null {
  try {
    const raw = storage.getItem(SEEN_TURNS_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const result: SeenTurns = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") result[key] = value;
    }
    return result;
  } catch {
    return null;
  }
}

export function saveSeenTurns(storage: StorageLike, seen: SeenTurns): void {
  try {
    storage.setItem(SEEN_TURNS_KEY, JSON.stringify(seen));
  } catch {
    // Storage can be unavailable in private contexts.
  }
}

export function loadActiveSession(storage: StorageLike): string | null {
  try {
    const value = storage.getItem(ACTIVE_SESSION_KEY);
    return typeof value === "string" && value ? value : null;
  } catch {
    return null;
  }
}

export function saveActiveSession(storage: StorageLike, sessionId: string | null): void {
  try {
    if (sessionId) storage.setItem(ACTIVE_SESSION_KEY, sessionId);
    else storage.removeItem(ACTIVE_SESSION_KEY);
  } catch {
    // Storage can be unavailable in private contexts.
  }
}

export function loadResumedTurns(storage: StorageLike): ResumedTurnMarkers {
  try {
    const raw = storage.getItem(RESUMED_TURNS_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: ResumedTurnMarkers = {};
    for (const [id, value] of Object.entries(parsed)) {
      if (!value || typeof value !== "object") continue;
      const record = value as Record<string, unknown>;
      if (typeof record.cursor !== "number" || !Number.isFinite(record.cursor)) continue;
      result[id] = {
        turnId: typeof record.turnId === "string" ? record.turnId : null,
        cursor: record.cursor,
      };
    }
    return result;
  } catch {
    return {};
  }
}

export function saveResumedTurns(storage: StorageLike, markers: ResumedTurnMarkers): void {
  try {
    if (Object.keys(markers).length === 0) storage.removeItem(RESUMED_TURNS_KEY);
    else storage.setItem(RESUMED_TURNS_KEY, JSON.stringify(markers));
  } catch {
    // Storage can be unavailable in private contexts.
  }
}

export function pruneResumedTurns(
  markers: ResumedTurnMarkers,
  sessions: SessionSummary[],
): ResumedTurnMarkers {
  const ids = new Set(sessions.map((item) => item.session.id));
  let changed = false;
  const next: ResumedTurnMarkers = { ...markers };
  for (const id of Object.keys(next)) {
    if (!ids.has(id)) {
      delete next[id];
      changed = true;
    }
  }
  return changed ? next : markers;
}

export function isUnreadCompleted(item: SessionSummary, seen: SeenTurns): boolean {
  if (item.status === "running" || item.status === "blocked" || item.status === "unknown") {
    return false;
  }
  return item.lastTurn?.status === "completed" && seen[item.session.id] !== item.lastTurn.turnId;
}

export function pruneSeenTurns(seen: SeenTurns, sessions: SessionSummary[]): SeenTurns {
  const ids = new Set(sessions.map((item) => item.session.id));
  let changed = false;
  const next: SeenTurns = { ...seen };
  for (const id of Object.keys(next)) {
    if (!ids.has(id)) {
      delete next[id];
      changed = true;
    }
  }
  return changed ? next : seen;
}

export function markSessionSeen(seen: SeenTurns, summary: SessionSummary): SeenTurns {
  if (summary.lastTurn?.status !== "completed") return seen;
  if (seen[summary.session.id] === summary.lastTurn.turnId) return seen;
  return { ...seen, [summary.session.id]: summary.lastTurn.turnId };
}

export function deriveWorkspaceIndicator(
  sessions: SessionSummary[],
  seen: SeenTurns,
): { state: WorkspaceIndicatorState; breathe: boolean; label: string } {
  const anyRunning = sessions.some((item) => item.status === "running");
  const needsUser = sessions.some((item) => item.status === "blocked");
  const completedUnread = sessions.some((item) => isUnreadCompleted(item, seen));
  let state: WorkspaceIndicatorState = "idle";
  if (needsUser) state = "needs_user";
  else if (anyRunning) state = "running";
  else if (completedUnread) state = "completed";
  const labels: Record<WorkspaceIndicatorState, string> = {
    idle: "空闲",
    running: "运行中",
    needs_user: "需要处理",
    completed: "已完成",
  };
  return { state, breathe: anyRunning, label: labels[state] };
}

export function sessionIndicator(item: SessionSummary, seen: SeenTurns): SessionIndicator {
  if (item.status === "blocked") return "needs_user";
  if (item.status === "running") return "running";
  if (item.status === "unknown") return "unknown";
  if (isUnreadCompleted(item, seen)) return "completed";
  return "idle";
}

export function buildWorkspaces(input: {
  workspaces: WorkspaceMeta[];
  sessions: SessionSummary[];
  seenTurns: SeenTurns;
}): Workspace[] {
  const byId = new Map<string, Workspace>();
  const result: Workspace[] = [];
  for (const meta of input.workspaces) {
    const workspace: Workspace = {
      id: meta.id,
      key: pathKey(meta.path),
      path: normalizePath(meta.path),
      name: meta.name,
      label: workspaceDisplayLabel(meta.name, meta.path),
      createdAt: meta.createdAt,
      sessions: [],
      archivedSessions: [],
      order: result.length,
      isDefault: meta.id === "default",
    };
    byId.set(meta.id, workspace);
    result.push(workspace);
  }
  for (const item of input.sessions) {
    const workspace = byId.get(item.session.workspaceId);
    if (!workspace) continue;
    if (item.session.archived) workspace.archivedSessions.push(item);
    else workspace.sessions.push(item);
  }
  for (const workspace of result) {
    workspace.sessions.sort((left, right) =>
      (right.session.updatedAt ?? "").localeCompare(left.session.updatedAt ?? ""),
    );
    workspace.archivedSessions.sort((left, right) =>
      (right.session.updatedAt ?? "").localeCompare(left.session.updatedAt ?? ""),
    );
  }
  return result;
}

export function lastTurnFromSnapshot(turns: Array<{ turn_id: string; status: string; ended_at?: string | null }> | undefined): LastTurnSummary | null {
  if (!turns) return null;
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index];
    if (!turn || turn.status === "running" || !turn.ended_at) continue;
    if (turn.status === "completed" || turn.status === "canceled" || turn.status === "failed") {
      return { turnId: turn.turn_id, status: turn.status, endedAt: turn.ended_at };
    }
  }
  return null;
}
