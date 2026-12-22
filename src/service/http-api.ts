import { timingSafeEqual } from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { AppError, mapHiboError } from "../shared/errors.js";
import type { Logger } from "../shared/log.js";
import { isValidSessionId, isValidWorkspaceId } from "../shared/paths.js";
import {
  DELIVERIES,
  MAX_SESSION_TITLE_LENGTH,
  MODEL_PROVIDERS,
  SERVICE_PROTOCOL,
  SERVICE_VERSION,
  THINKING_LEVELS,
  type Delivery,
  type ErrorEnvelope,
  type ModelProvider,
  type ThinkingLevel,
  type TurnEvent,
} from "../shared/protocol.js";
import type { AgentService } from "./agent-service.js";
import { listDirectories } from "./fs-browse.js";
import type { HostManager } from "./host-manager.js";
import { createWebStatic, type WebStaticApp } from "./web-static.js";

const JSON_BODY_LIMIT = 1024 * 1024;
const ATTACHMENT_BODY_LIMIT = 32 * 1024 * 1024;
const SSE_HEARTBEAT_MS = 15_000;

export interface ApiServerOptions {
  token: string;
  agentService: AgentService;
  hostManager: HostManager;
  logger: Logger;
  requestShutdown: () => void;
  webRoot?: string;
  port?: number;
}

interface ApiContext extends ApiServerOptions {
  web: WebStaticApp;
}

export interface ApiServerHandle {
  port: number;
  close(): Promise<void>;
}

class BodyTooLargeError extends AppError {
  constructor() {
    super("payload_too_large", 413, "请求体超过大小上限");
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) {
    if (!res.writableEnded) res.end();
    return;
  }
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": payload.length,
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function sendError(res: ServerResponse, error: AppError): void {
  const body: ErrorEnvelope = {
    error: { code: error.code, message: error.message, retryable: error.retryable },
  };
  sendJson(res, error.status, body);
}

function authorized(header: string | undefined, token: string): boolean {
  if (!header || !header.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(header.slice("Bearer ".length), "utf8");
  const expected = Buffer.from(token, "utf8");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const declared = req.headers["content-length"];
    if (declared !== undefined) {
      const size = Number(declared);
      if (Number.isFinite(size) && size > limit) {
        req.resume();
        reject(new BodyTooLargeError());
        return;
      }
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const cleanup = (): void => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      req.off("aborted", onAborted);
    };
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };
    const onData = (chunk: Buffer): void => {
      size += chunk.length;
      if (size > limit) {
        finish(() => reject(new BodyTooLargeError()));
        req.resume();
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = (): void => finish(() => resolve(Buffer.concat(chunks)));
    const onError = (error: Error): void =>
      finish(() => reject(AppError.invalidRequest(`读取请求体失败: ${error.message}`)));
    const onAborted = (): void =>
      finish(() => reject(AppError.invalidRequest("请求体读取中断")));
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("aborted", onAborted);
  });
}

async function parseJsonObject(
  req: IncomingMessage,
  options: { limit?: number; allowEmpty?: boolean } = {},
): Promise<Record<string, unknown>> {
  const raw = await readBody(req, options.limit ?? JSON_BODY_LIMIT);
  if (raw.length === 0) {
    if (options.allowEmpty) return {};
    throw AppError.invalidRequest("请求体不能为空");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    throw AppError.invalidRequest("请求体不是合法 JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw AppError.invalidRequest("请求体必须是 JSON 对象");
  }
  return parsed as Record<string, unknown>;
}

function rejectUnknownKeys(body: Record<string, unknown>, allowed: readonly string[]): void {
  const keys = new Set(allowed);
  for (const key of Object.keys(body)) {
    if (!keys.has(key)) throw AppError.invalidRequest(`未知字段: ${key}`);
  }
}

function rejectUnknownQuery(url: URL, allowed: readonly string[]): void {
  const keys = new Set(allowed);
  for (const key of url.searchParams.keys()) {
    if (!keys.has(key)) throw AppError.invalidRequest(`未知查询参数: ${key}`);
  }
}

function optionalString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw AppError.invalidRequest(`${key} 必须是字符串`);
  return value;
}

function parseAfter(url: URL): number {
  const raw = url.searchParams.get("after");
  if (raw === null || raw === "") return 0;
  if (!/^\d+$/.test(raw)) throw AppError.invalidRequest("after 必须是非负整数");
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) throw AppError.invalidRequest("after 超出范围");
  return value;
}

function parseOptionalPositiveInt(url: URL, key: string, max?: number): number | undefined {
  const raw = url.searchParams.get(key);
  if (raw === null) return undefined;
  if (raw === "") throw AppError.invalidRequest(`${key} 不能为空`);
  if (!/^\d+$/.test(raw)) throw AppError.invalidRequest(`${key} 必须是非负整数`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) throw AppError.invalidRequest(`${key} 超出范围`);
  if (value < (key === "limit" ? 1 : 0)) {
    throw AppError.invalidRequest(`${key} 超出范围`);
  }
  if (max !== undefined && value > max) {
    throw AppError.invalidRequest(`${key} 不得超过 ${max}`);
  }
  return value;
}

function parseTurnId(url: URL): string | undefined {
  const value = url.searchParams.get("turnId");
  if (value === null) return undefined;
  if (!value) throw AppError.invalidRequest("turnId 不能为空");
  return value;
}

function parseSessionId(id: string): string {
  if (!isValidSessionId(id)) throw AppError.invalidRequest("会话 ID 不合法");
  return id;
}

function parseWorkspaceId(id: string): string {
  if (!isValidWorkspaceId(id)) throw AppError.invalidRequest("工作区 ID 不合法");
  return id;
}

function optionalBoolean(body: Record<string, unknown>, key: string): boolean | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw AppError.invalidRequest(`${key} 必须是布尔值`);
  return value;
}

interface ParsedMessageRequest {
  clientId: string;
  text: string;
  attachmentIds: string[];
  delivery: Delivery;
}

function parseMessageRequest(body: Record<string, unknown>): ParsedMessageRequest {
  rejectUnknownKeys(body, ["clientId", "text", "attachmentIds", "delivery"]);
  const clientId = body.clientId;
  if (typeof clientId !== "string" || !clientId.trim() || clientId.length > 200) {
    throw AppError.invalidRequest("clientId 必须是长度 1 到 200 的非空字符串");
  }
  const text = body.text;
  if (text !== undefined && typeof text !== "string") {
    throw AppError.invalidRequest("text 必须是字符串");
  }
  const attachmentIds = body.attachmentIds;
  if (attachmentIds !== undefined) {
    if (
      !Array.isArray(attachmentIds) ||
      attachmentIds.some((item) => typeof item !== "string" || item.length === 0)
    ) {
      throw AppError.invalidRequest("attachmentIds 必须是非空字符串数组");
    }
  }
  const delivery = body.delivery;
  if (delivery !== undefined) {
    if (typeof delivery !== "string" || !(DELIVERIES as readonly string[]).includes(delivery)) {
      throw AppError.invalidRequest("delivery 必须是 steer、interrupt 或 next_turn");
    }
  }
  const normalizedText = text ?? "";
  const normalizedAttachments = (attachmentIds as string[] | undefined) ?? [];
  if (!normalizedText.trim() && normalizedAttachments.length === 0) {
    throw AppError.invalidRequest("text 或附件至少需要一个");
  }
  return {
    clientId,
    text: normalizedText,
    attachmentIds: normalizedAttachments,
    delivery: (delivery as Delivery | undefined) ?? "steer",
  };
}

async function handleEvents(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  id: string,
  options: ApiServerOptions,
): Promise<void> {
  rejectUnknownQuery(url, ["after", "turnId", "before", "limit"]);
  const after = parseAfter(url);
  const turnId = parseTurnId(url);
  const limit = parseOptionalPositiveInt(url, "limit", 200);
  const before = parseOptionalPositiveInt(url, "before");
  const accept = String(req.headers.accept ?? "");
  const wantsSse = accept
    .split(",")
    .some((part) => part.trim().toLowerCase().startsWith("text/event-stream"));
  if (limit !== undefined || before !== undefined) {
    if (url.searchParams.has("after") || turnId !== undefined) {
      throw AppError.invalidRequest("分页查询不能与 after 或 turnId 同时使用");
    }
    if (wantsSse) throw AppError.invalidRequest("分页查询只支持 JSON");
    const batch = await options.agentService.eventsPage(id, {
      ...(before !== undefined ? { before } : {}),
      limit: limit ?? 50,
    });
    sendJson(res, 200, batch);
    return;
  }
  if (!wantsSse) {
    const batch = await options.agentService.eventsJson(id, after, turnId);
    sendJson(res, 200, batch);
    return;
  }

  const controller = new AbortController();
  let finished = false;
  const onClose = (): void => {
    if (!finished) controller.abort();
  };
  res.on("close", onClose);

  let stream: AsyncGenerator<TurnEvent, void, unknown>;
  try {
    stream = await options.agentService.openEventStream(id, {
      after,
      turnId: turnId ?? null,
      signal: controller.signal,
    });
  } catch (error) {
    finished = true;
    res.off("close", onClose);
    throw error;
  }
  if (res.destroyed) {
    finished = true;
    res.off("close", onClose);
    controller.abort();
    try {
      await stream.return(undefined);
    } catch {
      // Ignore generator cleanup failure.
    }
    return;
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  res.write(": connected\n\n");

  const heartbeat = setInterval(() => {
    if (!res.writableEnded) res.write(": ping\n\n");
  }, SSE_HEARTBEAT_MS);
  heartbeat.unref();

  try {
    for await (const event of stream) {
      if (res.writableEnded) break;
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    }
  } catch (error) {
    if (!res.writableEnded) {
      const mapped = mapHiboError(error);
      options.logger.warn(`event stream failed: session=${id}: ${mapped.message}`);
    }
  } finally {
    finished = true;
    clearInterval(heartbeat);
    res.off("close", onClose);
    controller.abort();
    try {
      await stream.return(undefined);
    } catch {
      // Ignore generator cleanup failure.
    }
    if (!res.writableEnded) res.end();
  }
}

function decodeFileName(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  options: ApiContext,
): Promise<void> {
  const method = (req.method ?? "GET").toUpperCase();
  let url: URL;
  try {
    url = new URL(req.url ?? "/", "http://127.0.0.1");
  } catch {
    throw AppError.invalidRequest("URL 不合法");
  }
  const pathname = url.pathname;

  if (method === "GET" && pathname === "/health") {
    rejectUnknownQuery(url, []);
    sendJson(res, 200, { status: "ok", version: SERVICE_VERSION, protocol: SERVICE_PROTOCOL });
    return;
  }

  if (method === "GET" && options.web.matches(pathname)) {
    rejectUnknownQuery(url, []);
    await options.web.serve(res, pathname);
    return;
  }

  if (method === "GET" && pathname === "/v2/preview") {
    const ticket = url.searchParams.get("ticket") ?? "";
    const file = options.agentService.readPreviewFile(ticket);
    res.writeHead(200, {
      "Content-Type": file.contentType,
      "Content-Length": file.bytes.length,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(file.bytes);
    return;
  }

  if (!authorized(req.headers.authorization, options.token)) {
    throw AppError.unauthorized();
  }

  if (pathname === "/health") {
    throw AppError.methodNotAllowed("只支持 GET");
  }
  if (options.web.matches(pathname)) {
    throw AppError.methodNotAllowed("只支持 GET");
  }

  let segments: string[];
  try {
    segments = pathname
      .split("/")
      .filter((part) => part.length > 0)
      .map((part) => decodeURIComponent(part));
  } catch {
    throw AppError.invalidRequest("路径编码不合法");
  }
  if (segments[0] !== "v2") throw AppError.notFound("路由不存在");
  const isEventsResource =
    segments.length === 4 && segments[1] === "sessions" && segments[3] === "events";
  const isDirectoryResource =
    segments.length === 3 && segments[1] === "fs" && segments[2] === "directories";
  const isAttachmentContentResource =
    segments.length === 3 && segments[1] === "attachments" && segments[2] === "content";
  if (!isEventsResource && !isDirectoryResource && !isAttachmentContentResource) {
    rejectUnknownQuery(url, []);
  }

  if (segments.length === 2 && segments[1] === "info") {
    if (method !== "GET") throw AppError.methodNotAllowed("只支持 GET");
    sendJson(res, 200, await options.agentService.info());
    return;
  }

  if (segments.length === 2 && segments[1] === "skills") {
    if (method !== "GET") throw AppError.methodNotAllowed("只支持 GET");
    sendJson(res, 200, { skills: options.agentService.listSkills() });
    return;
  }

  if (segments.length === 3 && segments[1] === "settings" && segments[2] === "model") {
    if (method === "GET") {
      sendJson(res, 200, { modelConfig: options.agentService.getModelConfig() });
      return;
    }
    if (method === "PUT") {
      const body = await parseJsonObject(req);
      rejectUnknownKeys(body, ["provider", "baseUrl", "model", "thinking", "apiKey", "clearApiKey"]);
      if (
        typeof body.provider !== "string" ||
        !(MODEL_PROVIDERS as readonly string[]).includes(body.provider)
      ) {
        throw AppError.invalidRequest(
          `不支持的模型协议: ${String(body.provider)}（可选 openai-compatible、anthropic）`,
        );
      }
      if (typeof body.baseUrl !== "string" || typeof body.model !== "string") {
        throw AppError.invalidRequest("baseUrl 和 model 必须是字符串");
      }
      if (
        body.thinking !== undefined &&
        (typeof body.thinking !== "string" ||
          !(THINKING_LEVELS as readonly string[]).includes(body.thinking))
      ) {
        throw AppError.invalidRequest(
          "thinking 必须是 off、minimal、low、medium、high、xhigh 或 max",
        );
      }
      if (body.apiKey !== undefined && typeof body.apiKey !== "string") {
        throw AppError.invalidRequest("apiKey 必须是字符串");
      }
      if (body.clearApiKey !== undefined && typeof body.clearApiKey !== "boolean") {
        throw AppError.invalidRequest("clearApiKey 必须是布尔值");
      }
      const result = await options.agentService.updateModelConfig({
        provider: body.provider as ModelProvider,
        baseUrl: body.baseUrl,
        model: body.model,
        thinking: body.thinking as ThinkingLevel | undefined,
        apiKey: body.apiKey,
        clearApiKey: body.clearApiKey,
      });
      sendJson(res, 200, result);
      return;
    }
    throw AppError.methodNotAllowed("只支持 GET 或 PUT");
  }

  if (
    segments.length === 4 &&
    segments[1] === "settings" &&
    segments[2] === "model" &&
    segments[3] === "discover"
  ) {
    if (method !== "POST") throw AppError.methodNotAllowed("只支持 POST");
    const body = await parseJsonObject(req);
    rejectUnknownKeys(body, ["provider", "baseUrl", "apiKey"]);
    if (
      typeof body.provider !== "string" ||
      !(MODEL_PROVIDERS as readonly string[]).includes(body.provider)
    ) {
      throw AppError.invalidRequest(
        `不支持的模型协议: ${String(body.provider)}（可选 openai-compatible、anthropic）`,
      );
    }
    if (typeof body.baseUrl !== "string") {
      throw AppError.invalidRequest("baseUrl 必须是字符串");
    }
    if (body.apiKey !== undefined && typeof body.apiKey !== "string") {
      throw AppError.invalidRequest("apiKey 必须是字符串");
    }
    const models = await options.agentService.discoverModels({
      provider: body.provider as ModelProvider,
      baseUrl: body.baseUrl,
      apiKey: body.apiKey,
    });
    sendJson(res, 200, { models });
    return;
  }

  if (isDirectoryResource) {
    if (method !== "GET") throw AppError.methodNotAllowed("只支持 GET");
    rejectUnknownQuery(url, ["path"]);
    const raw = url.searchParams.get("path");
    const inputPath = raw === null || raw.length === 0 ? undefined : raw;
    sendJson(res, 200, listDirectories(inputPath));
    return;
  }

  if (isAttachmentContentResource) {
    if (method !== "GET") throw AppError.methodNotAllowed("只支持 GET");
    rejectUnknownQuery(url, ["artifact"]);
    const artifact = url.searchParams.get("artifact");
    if (!artifact) throw AppError.invalidRequest("artifact 不能为空");
    const file = options.agentService.readAttachment(artifact);
    res.writeHead(200, {
      "Content-Type": file.contentType,
      "Content-Length": file.bytes.length,
      "Cache-Control": "no-store",
    });
    res.end(file.bytes);
    return;
  }

  if (segments.length === 3 && segments[1] === "attachments" && segments[2] === "open") {
    if (method !== "POST") throw AppError.methodNotAllowed("只支持 POST");
    const body = await parseJsonObject(req);
    rejectUnknownKeys(body, ["artifact"]);
    if (typeof body.artifact !== "string" || !body.artifact.trim()) {
      throw AppError.invalidRequest("artifact 必须是非空字符串");
    }
    await options.agentService.openAttachment(body.artifact);
    sendJson(res, 200, { opened: true });
    return;
  }

  if (segments.length === 2 && segments[1] === "workspaces") {
    if (method === "GET") {
      sendJson(res, 200, { workspaces: options.agentService.listWorkspaces() });
      return;
    }
    if (method === "POST") {
      const body = await parseJsonObject(req);
      rejectUnknownKeys(body, ["name", "path"]);
      const workspacePath = body.path;
      if (typeof workspacePath !== "string") {
        throw AppError.invalidRequest("path 必须是字符串");
      }
      const name = optionalString(body, "name");
      const workspace = options.agentService.createWorkspace({ name, path: workspacePath });
      sendJson(res, 201, { workspace });
      return;
    }
    throw AppError.methodNotAllowed("只支持 GET 或 POST");
  }

  if (segments.length === 3 && segments[1] === "workspaces" && segments[2] === "order") {
    if (method !== "PUT") throw AppError.methodNotAllowed("只支持 PUT");
    const body = await parseJsonObject(req);
    rejectUnknownKeys(body, ["ids"]);
    const ids = body.ids;
    if (!Array.isArray(ids) || ids.some((item) => typeof item !== "string")) {
      throw AppError.invalidRequest("ids 必须是字符串数组");
    }
    const workspaces = options.agentService.reorderWorkspaces(ids as string[]);
    sendJson(res, 200, { workspaces });
    return;
  }

  if (segments.length === 3 && segments[1] === "workspaces") {
    const id = parseWorkspaceId(segments[2] ?? "");
    if (method === "PATCH") {
      const body = await parseJsonObject(req);
      rejectUnknownKeys(body, ["name", "path"]);
      const name = optionalString(body, "name");
      const workspacePath = optionalString(body, "path");
      if (name === undefined && workspacePath === undefined) {
        throw AppError.invalidRequest("至少需要修改 name 或 path");
      }
      const workspace = options.agentService.updateWorkspace(id, { name, path: workspacePath });
      sendJson(res, 200, { workspace });
      return;
    }
    if (method === "DELETE") {
      await options.agentService.deleteWorkspace(id);
      res.writeHead(204);
      res.end();
      return;
    }
    throw AppError.methodNotAllowed("只支持 PATCH 或 DELETE");
  }

  if (segments.length === 2 && segments[1] === "attachments") {
    if (method !== "POST") throw AppError.methodNotAllowed("只支持 POST");
    const bytes = await readBody(req, ATTACHMENT_BODY_LIMIT);
    if (bytes.length === 0) throw AppError.invalidRequest("附件内容不能为空");
    const rawName = req.headers["x-file-name"];
    const trimmedName = (Array.isArray(rawName) ? rawName[0] : rawName)?.trim();
    const rawEncoding = req.headers["x-file-name-encoding"];
    const encoding = (Array.isArray(rawEncoding) ? rawEncoding[0] : rawEncoding)?.trim().toLowerCase();
    const name = trimmedName
      ? encoding === "uri-component"
        ? decodeFileName(trimmedName)
        : trimmedName
      : "attachment";
    const rawType = req.headers["content-type"];
    const contentType = (Array.isArray(rawType) ? rawType[0] : rawType) ?? "";
    const mediaType = contentType.split(";")[0]?.trim() || "application/octet-stream";
    const record = await options.agentService.uploadAttachment(name, bytes, mediaType);
    sendJson(res, 201, record);
    return;
  }

  if (segments.length === 3 && segments[1] === "service" && segments[2] === "stop") {
    if (method !== "POST") throw AppError.methodNotAllowed("只支持 POST");
    const body = await parseJsonObject(req, { allowEmpty: true });
    rejectUnknownKeys(body, []);
    res.once("finish", () => {
      options.requestShutdown();
    });
    sendJson(res, 202, { status: "stopping" });
    return;
  }

  if (segments.length === 3 && segments[1] === "host" && segments[2] === "restart") {
    if (method !== "POST") throw AppError.methodNotAllowed("只支持 POST");
    const body = await parseJsonObject(req, { allowEmpty: true });
    rejectUnknownKeys(body, []);
    if (await options.agentService.hasActiveTurns()) {
      throw AppError.busy("存在运行中的会话，稍后再重启 Host");
    }
    try {
      await options.hostManager.restart();
    } catch (error) {
      throw error instanceof AppError
        ? error
        : AppError.hostUnavailable(
            `hibo Host 重启失败: ${error instanceof Error ? error.message : String(error)}`,
          );
    }
    sendJson(res, 200, await options.agentService.info());
    return;
  }

  if (segments.length === 2 && segments[1] === "sessions") {
    if (method === "GET") {
      sendJson(res, 200, { sessions: await options.agentService.listSessions() });
      return;
    }
    if (method === "POST") {
      const body = await parseJsonObject(req, { allowEmpty: true });
      rejectUnknownKeys(body, ["title", "cwd", "workspaceId"]);
      const title = optionalString(body, "title");
      const cwd = optionalString(body, "cwd");
      const workspaceId = optionalString(body, "workspaceId");
      const session = options.agentService.createSession({ title, cwd, workspaceId });
      sendJson(res, 201, { session });
      return;
    }
    throw AppError.methodNotAllowed("只支持 GET 或 POST");
  }

  if (segments.length >= 3 && segments[1] === "sessions") {
    const id = parseSessionId(segments[2] ?? "");
    if (segments.length === 3) {
      if (method === "GET") {
        sendJson(res, 200, await options.agentService.getSession(id));
        return;
      }
      if (method === "PATCH") {
        const body = await parseJsonObject(req);
        rejectUnknownKeys(body, ["title", "archived"]);
        const hasTitle = body.title !== undefined;
        const archived = optionalBoolean(body, "archived");
        if (!hasTitle && archived === undefined) {
          throw AppError.invalidRequest("至少需要修改 title 或 archived");
        }
        let title: string | undefined;
        if (hasTitle) {
          if (typeof body.title !== "string" || !body.title.trim()) {
            throw AppError.invalidRequest("title 必须是非空字符串");
          }
          title = body.title.trim();
          if (title.length > MAX_SESSION_TITLE_LENGTH) {
            throw AppError.invalidRequest(`会话标题不得超过 ${MAX_SESSION_TITLE_LENGTH} 个字符`);
          }
        }
        let session;
        if (title !== undefined) session = options.agentService.renameSession(id, title);
        if (archived !== undefined) session = options.agentService.setSessionArchived(id, archived);
        sendJson(res, 200, { session });
        return;
      }
      if (method === "DELETE") {
        await options.agentService.deleteSession(id);
        res.writeHead(204);
        res.end();
        return;
      }
      throw AppError.methodNotAllowed("只支持 GET、PATCH 或 DELETE");
    }
    if (segments.length === 4) {
      const action = segments[3];
      if (action === "messages") {
        if (method !== "POST") throw AppError.methodNotAllowed("只支持 POST");
        const body = await parseJsonObject(req);
        const receipt = await options.agentService.submitMessage(id, parseMessageRequest(body));
        sendJson(res, 202, receipt);
        return;
      }
      if (action === "cancel") {
        if (method !== "POST") throw AppError.methodNotAllowed("只支持 POST");
        const body = await parseJsonObject(req, { allowEmpty: true });
        rejectUnknownKeys(body, []);
        sendJson(res, 202, await options.agentService.cancelSession(id));
        return;
      }
      if (action === "resume") {
        if (method !== "POST") throw AppError.methodNotAllowed("只支持 POST");
        const body = await parseJsonObject(req, { allowEmpty: true });
        rejectUnknownKeys(body, []);
        sendJson(res, 202, await options.agentService.resumeSession(id));
        return;
      }
      if (action === "preview-url") {
        if (method !== "POST") throw AppError.methodNotAllowed("只支持 POST");
        const body = await parseJsonObject(req);
        rejectUnknownKeys(body, ["path"]);
        if (typeof body.path !== "string" || !body.path.trim()) {
          throw AppError.invalidRequest("path 必须是非空字符串");
        }
        sendJson(res, 200, options.agentService.createFilePreview(id, body.path));
        return;
      }
      if (action === "events") {
        if (method !== "GET") throw AppError.methodNotAllowed("只支持 GET");
        await handleEvents(req, res, url, id, options);
        return;
      }
    }
    if (segments.length === 5 && segments[3] === "files" && segments[4] === "open") {
      if (method !== "POST") throw AppError.methodNotAllowed("只支持 POST");
      const body = await parseJsonObject(req);
      rejectUnknownKeys(body, ["path", "mode"]);
      if (typeof body.path !== "string" || !body.path.trim()) {
        throw AppError.invalidRequest("path 必须是非空字符串");
      }
      const mode =
        body.mode === undefined
          ? "default"
          : body.mode === "default" ||
              body.mode === "reveal" ||
              body.mode === "openWith"
            ? body.mode
            : null;
      if (mode === null) {
        throw AppError.invalidRequest("mode 必须是 default、reveal 或 openWith");
      }
      await options.agentService.openSessionFile(id, body.path, mode);
      sendJson(res, 200, { opened: true });
      return;
    }
    if (segments.length === 5 && segments[3] === "files" && segments[4] === "icon") {
      if (method !== "POST") throw AppError.methodNotAllowed("只支持 POST");
      const body = await parseJsonObject(req);
      rejectUnknownKeys(body, ["path"]);
      if (typeof body.path !== "string" || !body.path.trim()) {
        throw AppError.invalidRequest("path 必须是非空字符串");
      }
      sendJson(res, 200, await options.agentService.getSessionFileIcon(id, body.path));
      return;
    }
  }

  throw AppError.notFound("路由不存在");
}

function logAndSendError(
  req: IncomingMessage,
  res: ServerResponse,
  error: unknown,
  logger: Logger,
): void {
  const mapped = mapHiboError(error);
  if (mapped.status >= 500) {
    logger.error(
      `http ${req.method ?? "?"} ${req.url ?? "?"} failed: ${mapped.code}: ${mapped.message}`,
    );
  }
  try {
    sendError(res, mapped);
  } catch {
    if (!res.writableEnded) res.end();
  }
}

export async function startApiServer(options: ApiServerOptions): Promise<ApiServerHandle> {
  const context: ApiContext = {
    ...options,
    web: createWebStatic({
      root: options.webRoot,
      boot: { token: options.token, version: SERVICE_VERSION, protocol: SERVICE_PROTOCOL },
    }),
  };
  const server = http.createServer((req, res) => {
    void handleRequest(req, res, context).catch((error: unknown) => {
      logAndSendError(req, res, error, context.logger);
    });
  });
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;
  server.on("clientError", (_error, socket) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(options.port ?? 0, "127.0.0.1");
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("本地服务未能获得监听端口");
  }

  return {
    port: address.port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
        server.closeAllConnections();
      }),
  };
}
