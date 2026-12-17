import type { LastTurnSummary, SessionSummary } from "../types.ts";
import {
  normalizePath,
  pathKey,
  workspaceLabel,
} from "./format.ts";

export const EXTRA_WORKSPACES_KEY = "hips.extraWorkspaces.v1";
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
  key: string;
  path: string;
  label: string;
  sessions: SessionSummary[];
  order: number;
}

export type WorkspaceIndicatorState = "idle" | "running" | "needs_user" | "completed";
export type SessionIndicator = "idle" | "running" | "needs_user" | "completed" | "unknown";

export type SeenTurns = Record<string, string>;

export function loadExtraWorkspaces(storage: StorageLike): string[] {
  try {
    const raw = storage.getItem(EXTRA_WORKSPACES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of parsed) {
      if (typeof item !== "string" || !item.trim()) continue;
      const normalized = normalizePath(item);
      const key = pathKey(normalized);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(normalized);
    }
    return result;
  } catch {
    return [];
  }
}

export function saveExtraWorkspaces(storage: StorageLike, workspaces: string[]): void {
  try {
    storage.setItem(EXTRA_WORKSPACES_KEY, JSON.stringify(workspaces));
  } catch {
    // Storage can be unavailable in private contexts.
  }
}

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

export function baselineSeenTurns(sessions: SessionSummary[]): SeenTurns {
  const seen: SeenTurns = {};
  for (const item of sessions) {
    if (item.status === "unknown") continue;
    if (item.lastTurn?.status === "completed") {
      seen[item.session.id] = item.lastTurn.turnId;
    }
  }
  return seen;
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

export function markWorkspaceSeen(
  seen: SeenTurns,
  sessions: SessionSummary[],
  workspacePath: string,
): SeenTurns {
  const key = pathKey(workspacePath);
  let next = seen;
  for (const item of sessions) {
    if (pathKey(item.session.workingDirectory) !== key) continue;
    next = markSessionSeen(next, item);
  }
  return next;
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
  sessions: SessionSummary[];
  extraWorkspaces: string[];
  defaultWorkspace: string;
}): Workspace[] {
  const { sessions, extraWorkspaces, defaultWorkspace } = input;
  const map = new Map<string, Workspace>();
  let order = 0;
  const register = (rawPath: string): Workspace => {
    const normalized = normalizePath(rawPath);
    const key = pathKey(normalized);
    let workspace = map.get(key);
    if (!workspace) {
      const isDefault = Boolean(defaultWorkspace) && key === pathKey(defaultWorkspace);
      workspace = {
        key,
        path: isDefault ? normalizePath(defaultWorkspace) : normalized,
        label: workspaceLabel(rawPath, defaultWorkspace),
        sessions: [],
        order: order++,
      };
      map.set(key, workspace);
    }
    return workspace;
  };
  if (defaultWorkspace) register(defaultWorkspace);
  for (const path of extraWorkspaces) register(path);
  for (const item of sessions) {
    const workspace = register(item.session.workingDirectory);
    workspace.sessions.push(item);
  }
  for (const workspace of map.values()) {
    workspace.sessions.sort((a, b) => (b.session.updatedAt ?? "").localeCompare(a.session.updatedAt ?? ""));
  }
  const defaultKey = defaultWorkspace ? pathKey(defaultWorkspace) : null;
  const withSessions: Workspace[] = [];
  const empty: Workspace[] = [];
  for (const workspace of map.values()) {
    if (workspace.sessions.length > 0) withSessions.push(workspace);
    else empty.push(workspace);
  }
  const latest = (workspace: Workspace): string => workspace.sessions[0]?.session.updatedAt ?? "";
  withSessions.sort((a, b) => latest(b).localeCompare(latest(a)) || a.order - b.order);
  empty.sort((a, b) => {
    if (a.key === defaultKey) return -1;
    if (b.key === defaultKey) return 1;
    return a.order - b.order;
  });
  return [...withSessions, ...empty];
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
