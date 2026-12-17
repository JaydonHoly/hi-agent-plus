import type { AttachmentRecord, MessageReceipt, SessionSnapshot, TurnEvent } from "hibo";

export type { AttachmentRecord, MessageReceipt, SessionSnapshot, TurnEvent };

export const SERVICE_VERSION = "0.1.0";
export const SERVICE_PROTOCOL = 1;
export const MAX_SESSION_TITLE_LENGTH = 200;

export const DELIVERIES = ["steer", "interrupt", "next_turn"] as const;
export type Delivery = (typeof DELIVERIES)[number];

export type SessionStatus = "idle" | "running" | "blocked" | "unknown";

export type TurnOutcome = "completed" | "canceled" | "failed";

export interface LastTurnSummary {
  turnId: string;
  status: TurnOutcome;
  endedAt: string;
}

export interface SessionMeta {
  schemaVersion: 1;
  id: string;
  title: string;
  workingDirectory: string;
  createdAt: string;
  updatedAt: string;
}

export interface SessionSummary {
  session: SessionMeta;
  status: SessionStatus;
  lastTurn: LastTurnSummary | null;
}

export interface SessionDetail {
  session: SessionMeta;
  status: SessionStatus;
  snapshot: SessionSnapshot | null;
}

export interface EventBatch {
  nextCursor: string;
  events: TurnEvent[];
}

export interface HostRunningInfo {
  status: "running";
  version?: string;
  protocol?: number;
  model?: string;
  capabilities?: unknown;
  [key: string]: unknown;
}

export interface HostUnavailableInfo {
  status: "unavailable";
  message: string;
}

export type HostInfo = HostRunningInfo | HostUnavailableInfo;

export interface ServiceInfo {
  version: string;
  protocol: number;
  home: string;
  defaultWorkspace: string;
  host: HostInfo;
}

export interface ServiceDiscovery {
  version: string;
  protocol: number;
  pid: number;
  port: number;
  token: string;
  home: string;
  startedAt: string;
}

export interface CreateSessionRequest {
  title?: string;
  cwd?: string;
}

export interface UpdateSessionRequest {
  title: string;
}

export interface SubmitMessageRequest {
  clientId: string;
  text?: string;
  attachmentIds?: string[];
  delivery?: Delivery;
}

export interface CancelResponse {
  sessionId: string;
  status: string;
}

export interface ResumeResponse {
  sessionId: string;
  accepted: boolean;
}

export interface StopResponse {
  status: "stopping";
}

export interface SessionEnvelope {
  session: SessionMeta;
}

export interface SessionListEnvelope {
  sessions: SessionSummary[];
}

export interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    retryable: boolean;
  };
}
