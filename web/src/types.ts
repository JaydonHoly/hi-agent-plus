export interface BootInfo {
  token: string;
  version: string;
  protocol: number;
}

export interface SkillSummary {
  name: string;
  description: string;
}

export type SessionStatus = "idle" | "running" | "blocked" | "unknown";
export type TurnOutcome = "completed" | "canceled" | "failed";

export interface LastTurnSummary {
  turnId: string;
  status: TurnOutcome;
}

export interface WorkspaceMeta {
  schemaVersion: number;
  id: string;
  name: string;
  path: string;
  createdAt: string;
}

export interface DirectoryEntry {
  name: string;
  path: string;
}

export interface DirectoryListing {
  path: string;
  parent: string | null;
  roots: string[];
  entries: DirectoryEntry[];
}

export interface SessionMeta {
  schemaVersion: number;
  id: string;
  title: string;
  workingDirectory: string;
  workspaceId: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SessionSummary {
  session: SessionMeta;
  status: SessionStatus;
  lastTurn: LastTurnSummary | null;
}

export interface SnapshotTurn {
  turn_id: string;
  status: string;
  text: string | null;
  usage: { input_tokens: number; output_tokens: number } | null;
}

export interface SessionSnapshot {
  turns: SnapshotTurn[];
  blocked: BlockedInfo | null;
}

export interface SessionDetail {
  session: SessionMeta;
  status: SessionStatus;
  snapshot: SessionSnapshot | null;
}

export interface TurnEvent {
  seq: number | null;
  type: string;
  ts?: string;
  turn_id?: string | null;
  data?: Record<string, unknown>;
}

export interface EventBatch {
  nextCursor?: string;
  events?: TurnEvent[];
  hasMore?: boolean;
}

export interface AttachmentRecord {
  id: string;
  name: string;
  media_type: string;
  size: number;
}

export interface MessageReceipt {
  message_id: string;
  seq: number;
}

export type ModelProvider = "openai-compatible" | "anthropic";
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface ModelConfigView {
  provider: ModelProvider;
  baseUrl: string;
  model: string;
  thinking: ThinkingLevel;
  apiKeyConfigured: boolean;
  configPath: string;
}

export interface UpdateModelConfigRequest {
  provider: ModelProvider;
  baseUrl: string;
  model: string;
  thinking?: ThinkingLevel;
  apiKey?: string;
  clearApiKey?: boolean;
}

export interface ModelOption {
  id: string;
}

export interface DiscoverModelsRequest {
  provider: ModelProvider;
  baseUrl: string;
  apiKey?: string;
}

export interface HostInfo {
  status: string;
  model?: string;
  message?: string;
  [key: string]: unknown;
}

export interface ServiceInfo {
  version: string;
  protocol: number;
  home: string;
  defaultWorkspace: string;
  host: HostInfo;
}

export interface UpdateModelConfigResponse {
  modelConfig: ModelConfigView;
  info: ServiceInfo;
}

export interface ApiErrorEnvelope {
  error?: {
    code?: string;
    message?: string;
    retryable?: boolean;
  };
}

export type ToastKind = "info" | "error" | "success";

export interface ToastItem {
  id: string;
  message: string;
  kind: ToastKind;
}

export interface PromptDialogState {
  kind: "prompt";
  id: string;
  title: string;
  label: string;
  value: string;
  placeholder?: string;
  hint?: string;
  confirmLabel: string;
  mono?: boolean;
  validate?: (value: string) => string | null;
}

export interface ConfirmDialogState {
  kind: "confirm";
  id: string;
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  danger?: boolean;
}

export type DialogState = PromptDialogState | ConfirmDialogState;

export interface AttachmentDraft {
  localId: string;
  name: string;
  size: number;
  mediaType: string;
  status: "uploading" | "ready" | "error";
  attachmentId: string | null;
  error: string | null;
}

export interface BlockedInfo {
  code: string;
  message: string;
  retryable: boolean;
}

export interface FilePreviewInfo {
  url: string;
  path: string;
  name: string;
}

export type SessionFileOpenMode = "default" | "reveal" | "openWith";

export type ConnectionStatus = "connected" | "disconnected" | "restored";
