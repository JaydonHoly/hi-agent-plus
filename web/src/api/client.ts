import type {
  ApiErrorEnvelope,
  AttachmentRecord,
  DirectoryListing,
  EventBatch,
  DiscoverModelsRequest,
  FilePreviewInfo,
  SessionFileOpenMode,
  MessageReceipt,
  ModelConfigView,
  ModelOption,
  ServiceInfo,
  SessionDetail,
  SessionMeta,
  SessionSummary,
  SkillSummary,
  TurnEvent,
  UpdateModelConfigRequest,
  UpdateModelConfigResponse,
  WorkspaceMeta,
} from "../types.ts";

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryable: boolean;

  constructor(
    message: string,
    options: { code?: string; status?: number; retryable?: boolean } = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.code = options.code ?? "internal";
    this.status = options.status ?? 0;
    this.retryable = Boolean(options.retryable);
  }
}

function networkError(error: unknown): ApiError {
  const message = error instanceof Error ? error.message : String(error);
  return new ApiError(`无法连接本地服务: ${message}`, {
    code: "network_error",
    retryable: true,
  });
}

async function responseError(response: Response): Promise<ApiError> {
  const text = await response.text().catch(() => "");
  if (text) {
    try {
      const parsed = JSON.parse(text) as ApiErrorEnvelope;
      const info = parsed.error;
      if (info && typeof info.code === "string") {
        return new ApiError(info.message || info.code, {
          code: info.code,
          status: response.status,
          retryable: Boolean(info.retryable),
        });
      }
    } catch {
      // Fall through to status mapping.
    }
  }
  return new ApiError(`本地服务返回 ${response.status}`, {
    code: response.status === 401 ? "unauthorized" : "internal",
    status: response.status,
    retryable: response.status >= 500,
  });
}

export interface HipsApi {
  getInfo(): Promise<ServiceInfo>;
  listSessions(): Promise<SessionSummary[]>;
  createSession(input: {
    title?: string;
    cwd?: string;
    workspaceId?: string;
  }): Promise<SessionMeta>;
  getSession(id: string): Promise<SessionDetail>;
  updateSession(
    id: string,
    patch: { title?: string; archived?: boolean },
  ): Promise<SessionMeta>;
  deleteSession(id: string): Promise<void>;
  listWorkspaces(): Promise<WorkspaceMeta[]>;
  createWorkspace(input: { path: string; name?: string }): Promise<WorkspaceMeta>;
  updateWorkspace(
    id: string,
    patch: { name?: string; path?: string },
  ): Promise<WorkspaceMeta>;
  deleteWorkspace(id: string): Promise<void>;
  reorderWorkspaces(ids: string[]): Promise<WorkspaceMeta[]>;
  listDirectories(path?: string): Promise<DirectoryListing>;
  submitMessage(
    id: string,
    payload: {
      clientId: string;
      text: string;
      attachmentIds: string[];
      delivery: "steer" | "interrupt" | "next_turn";
    },
  ): Promise<MessageReceipt>;
  cancelSession(id: string): Promise<unknown>;
  resumeSession(id: string): Promise<{ sessionId?: string; accepted?: boolean }>;
  getEvents(id: string, options?: { after?: number; turnId?: string }): Promise<EventBatch>;
  getEventsPage(
    id: string,
    options: { before?: number; limit: number },
  ): Promise<EventBatch>;
  uploadAttachment(file: File): Promise<AttachmentRecord>;
  getAttachmentContent(artifact: string): Promise<Blob>;
  openAttachment(artifact: string): Promise<void>;
  createFilePreview(sessionId: string, path: string): Promise<FilePreviewInfo>;
  openSessionFile(
    sessionId: string,
    path: string,
    mode?: SessionFileOpenMode,
  ): Promise<void>;
  getSessionFileIcon(
    sessionId: string,
    path: string,
  ): Promise<{ icon: string | null; appName?: string }>;
  getModelConfig(): Promise<ModelConfigView>;
  listSkills(): Promise<SkillSummary[]>;
  updateModelConfig(input: UpdateModelConfigRequest): Promise<UpdateModelConfigResponse>;
  discoverModels(input: DiscoverModelsRequest): Promise<ModelOption[]>;
  restartHost(): Promise<ServiceInfo>;
  eventsStream(
    id: string,
    options?: { after?: number; signal?: AbortSignal },
  ): AsyncGenerator<TurnEvent, void, unknown>;
}

export function createApi(options: { token: string; baseUrl?: string }): HipsApi {
  const { token } = options;
  const baseUrl = options.baseUrl ?? "";

  async function request<T>(
    method: string,
    path: string,
    requestOptions: { body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<T> {
    const headers: Record<string, string> = { ...(requestOptions.headers ?? {}) };
    if (token) headers.Authorization = `Bearer ${token}`;
    let body: string | undefined;
    if (requestOptions.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(requestOptions.body);
    }
    let response: Response;
    try {
      response = await fetch(`${baseUrl}${path}`, { method, headers, body });
    } catch (error) {
      throw networkError(error);
    }
    if (!response.ok) throw await responseError(response);
    if (response.status === 204) return null as T;
    const text = await response.text();
    return (text ? JSON.parse(text) : null) as T;
  }

  async function* streamSse(
    response: Response,
    signal?: AbortSignal,
  ): AsyncGenerator<TurnEvent, void, unknown> {
    if (!response.body) throw new ApiError("事件流没有响应体", { code: "internal" });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        buffer = buffer.replace(/\r\n/g, "\n");
        let boundary = buffer.indexOf("\n\n");
        while (boundary >= 0) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const dataLines = frame
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart());
          if (dataLines.length > 0) {
            const payload = dataLines.join("\n");
            try {
              yield JSON.parse(payload) as TurnEvent;
            } catch {
              // Ignore malformed frames; keep the stream usable.
            }
          }
          boundary = buffer.indexOf("\n\n");
        }
      }
    } catch (error) {
      if (signal?.aborted) return;
      throw networkError(error);
    } finally {
      try {
        await reader.cancel();
      } catch {
        // Reader may already be closed.
      }
    }
  }

  return {
    async getInfo() {
      return request<ServiceInfo>("GET", "/v2/info");
    },
    async listSessions() {
      const body = await request<{ sessions?: SessionSummary[] }>("GET", "/v2/sessions");
      return Array.isArray(body?.sessions) ? body.sessions : [];
    },
    async createSession(input) {
      const payload: { title?: string; cwd?: string; workspaceId?: string } = {};
      if (input.title !== undefined) payload.title = input.title;
      if (input.cwd !== undefined) payload.cwd = input.cwd;
      if (input.workspaceId !== undefined) payload.workspaceId = input.workspaceId;
      const body = await request<{ session: SessionMeta }>("POST", "/v2/sessions", {
        body: payload,
      });
      return body.session;
    },
    async getSession(id) {
      return request<SessionDetail>("GET", `/v2/sessions/${encodeURIComponent(id)}`);
    },
    async updateSession(id, patch) {
      const body = await request<{ session: SessionMeta }>(
        "PATCH",
        `/v2/sessions/${encodeURIComponent(id)}`,
        { body: patch },
      );
      return body.session;
    },
    async listWorkspaces() {
      const body = await request<{ workspaces?: WorkspaceMeta[] }>("GET", "/v2/workspaces");
      return Array.isArray(body?.workspaces) ? body.workspaces : [];
    },
    async createWorkspace(input) {
      const body = await request<{ workspace: WorkspaceMeta }>("POST", "/v2/workspaces", {
        body: input,
      });
      return body.workspace;
    },
    async updateWorkspace(id, patch) {
      const body = await request<{ workspace: WorkspaceMeta }>(
        "PATCH",
        `/v2/workspaces/${encodeURIComponent(id)}`,
        { body: patch },
      );
      return body.workspace;
    },
    async deleteWorkspace(id) {
      await request<null>("DELETE", `/v2/workspaces/${encodeURIComponent(id)}`);
    },
    async reorderWorkspaces(ids) {
      const body = await request<{ workspaces?: WorkspaceMeta[] }>(
        "PUT",
        "/v2/workspaces/order",
        { body: { ids } },
      );
      return Array.isArray(body?.workspaces) ? body.workspaces : [];
    },
    async listDirectories(path) {
      const query = path ? `?path=${encodeURIComponent(path)}` : "";
      return request<DirectoryListing>("GET", `/v2/fs/directories${query}`);
    },
    async deleteSession(id) {
      await request<null>("DELETE", `/v2/sessions/${encodeURIComponent(id)}`);
    },
    async submitMessage(id, payload) {
      return request<MessageReceipt>(
        "POST",
        `/v2/sessions/${encodeURIComponent(id)}/messages`,
        { body: payload },
      );
    },
    async cancelSession(id) {
      return request<unknown>("POST", `/v2/sessions/${encodeURIComponent(id)}/cancel`, {
        body: {},
      });
    },
    async resumeSession(id) {
      return request<{ sessionId?: string; accepted?: boolean }>(
        "POST",
        `/v2/sessions/${encodeURIComponent(id)}/resume`,
        { body: {} },
      );
    },
    async getEvents(id, eventsOptions = {}) {
      const params = new URLSearchParams();
      params.set("after", String(eventsOptions.after ?? 0));
      if (eventsOptions.turnId) params.set("turnId", eventsOptions.turnId);
      return request<EventBatch>(
        "GET",
        `/v2/sessions/${encodeURIComponent(id)}/events?${params.toString()}`,
      );
    },
    async getEventsPage(id, pageOptions) {
      const params = new URLSearchParams();
      params.set("limit", String(pageOptions.limit));
      if (pageOptions.before !== undefined) params.set("before", String(pageOptions.before));
      return request<EventBatch>(
        "GET",
        `/v2/sessions/${encodeURIComponent(id)}/events?${params.toString()}`,
      );
    },
    async uploadAttachment(file) {
      let response: Response;
      try {
        response = await fetch(`${baseUrl}/v2/attachments`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": file.type || "application/octet-stream",
            "X-File-Name": encodeURIComponent(file.name || "attachment"),
            "X-File-Name-Encoding": "uri-component",
          },
          body: file,
        });
      } catch (error) {
        throw networkError(error);
      }
      if (!response.ok) throw await responseError(response);
      return (await response.json()) as AttachmentRecord;
    },
    async getAttachmentContent(artifact) {
      let response: Response;
      try {
        response = await fetch(
          `${baseUrl}/v2/attachments/content?artifact=${encodeURIComponent(artifact)}`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
      } catch (error) {
        throw networkError(error);
      }
      if (!response.ok) throw await responseError(response);
      return response.blob();
    },
    async openAttachment(artifact) {
      await request<{ opened?: boolean }>("POST", "/v2/attachments/open", {
        body: { artifact },
      });
    },
    async createFilePreview(sessionId, path) {
      return request<FilePreviewInfo>(
        "POST",
        `/v2/sessions/${encodeURIComponent(sessionId)}/preview-url`,
        { body: { path } },
      );
    },
    async openSessionFile(sessionId, path, mode = "default") {
      await request<{ opened?: boolean }>(
        "POST",
        `/v2/sessions/${encodeURIComponent(sessionId)}/files/open`,
        { body: { path, mode } },
      );
    },
    async getSessionFileIcon(sessionId, path) {
      return request<{ icon: string | null; appName?: string }>(
        "POST",
        `/v2/sessions/${encodeURIComponent(sessionId)}/files/icon`,
        { body: { path } },
      );
    },
    async getModelConfig() {
      const body = await request<{ modelConfig: ModelConfigView }>(
        "GET",
        "/v2/settings/model",
      );
      return body.modelConfig;
    },
    async listSkills() {
      const body = await request<{ skills: SkillSummary[] }>("GET", "/v2/skills");
      return Array.isArray(body?.skills) ? body.skills : [];
    },
    async updateModelConfig(input) {
      return request<UpdateModelConfigResponse>("PUT", "/v2/settings/model", {
        body: input,
      });
    },
    async discoverModels(input) {
      const body = await request<{ models: ModelOption[] }>(
        "POST",
        "/v2/settings/model/discover",
        { body: input },
      );
      return Array.isArray(body?.models) ? body.models : [];
    },
    async restartHost() {
      return request<ServiceInfo>("POST", "/v2/host/restart", { body: {} });
    },
    async *eventsStream(id, streamOptions = {}) {
      const params = new URLSearchParams();
      params.set("after", String(streamOptions.after ?? 0));
      let response: Response;
      try {
        response = await fetch(
          `${baseUrl}/v2/sessions/${encodeURIComponent(id)}/events?${params.toString()}`,
          {
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: "text/event-stream",
            },
            signal: streamOptions.signal,
          },
        );
      } catch (error) {
        if (streamOptions.signal?.aborted) return;
        throw networkError(error);
      }
      if (!response.ok) throw await responseError(response);
      yield* streamSse(response, streamOptions.signal);
    },
  };
}
