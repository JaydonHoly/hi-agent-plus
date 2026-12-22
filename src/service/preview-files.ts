import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { AppError } from "../shared/errors.js";

const PREVIEW_TICKET_TTL_MS = 10 * 60 * 1000;
const MAX_PREVIEW_FILE_BYTES = 20 * 1024 * 1024;

const MIME_BY_EXTENSION: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".csv": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".pdf": "application/pdf",
  ".xml": "text/plain; charset=utf-8",
  ".yaml": "text/plain; charset=utf-8",
  ".yml": "text/plain; charset=utf-8",
};

export interface PreviewFileContent {
  bytes: Buffer;
  contentType: string;
  fileName: string;
  relativePath: string;
}

export interface PreviewFileInfo {
  url: string;
  path: string;
  name: string;
}

function withinRoot(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative.length > 0 &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

export function resolveSessionFilePath(
  workspaceDirectory: string,
  filePath: string,
): { resolved: string; relativePath: string } {
  if (typeof filePath !== "string" || !filePath.trim()) {
    throw AppError.invalidRequest("文件路径不能为空");
  }
  const root = path.resolve(workspaceDirectory);
  const candidate = path.isAbsolute(filePath)
    ? path.resolve(filePath)
    : path.resolve(root, filePath);
  if (!withinRoot(root, candidate)) {
    throw AppError.invalidRequest("文件路径必须位于当前会话工作区内");
  }
  let realRoot: string;
  let realTarget: string;
  try {
    realRoot = fs.realpathSync(root);
  } catch {
    throw AppError.notFound("会话工作区不存在");
  }
  try {
    realTarget = fs.realpathSync(candidate);
  } catch {
    throw AppError.notFound("文件不存在");
  }
  if (!withinRoot(realRoot, realTarget)) {
    throw AppError.invalidRequest("文件路径必须位于当前会话工作区内");
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(realTarget);
  } catch {
    throw AppError.notFound("文件不存在");
  }
  if (!stat.isFile()) throw AppError.invalidRequest("路径不是文件");
  return {
    resolved: realTarget,
    relativePath: path.relative(realRoot, realTarget).split(path.sep).join("/"),
  };
}

export function readSessionFile(
  workspaceDirectory: string,
  filePath: string,
): PreviewFileContent {
  const { resolved, relativePath } = resolveSessionFilePath(
    workspaceDirectory,
    filePath,
  );
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw AppError.notFound("文件不存在");
  }
  if (stat.size > MAX_PREVIEW_FILE_BYTES) {
    throw AppError.payloadTooLarge("文件过大，无法在浏览器中预览");
  }
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(resolved);
  } catch {
    throw AppError.notFound("文件无法读取");
  }
  const extension = path.extname(resolved).toLowerCase();
  return {
    bytes,
    contentType: MIME_BY_EXTENSION[extension] ?? "application/octet-stream",
    fileName: path.basename(resolved),
    relativePath,
  };
}

export type SessionFileOpenMode = "default" | "reveal" | "openWith";

function launchDetached(
  command: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, {
        env: { ...process.env, ...env },
        stdio: "ignore",
        windowsHide: false,
        detached: true,
      });
    } catch (error) {
      reject(
        AppError.internal(
          `打开文件失败: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
      return;
    }
    child.once("error", (error) => {
      reject(AppError.internal(`打开文件失败: ${error.message}`));
    });
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

function launchAndWait(
  command: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, {
        env: { ...process.env, ...env },
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      reject(
        AppError.internal(
          `打开文件失败: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
      return;
    }
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr += String(chunk);
      if (stderr.length > 2000) stderr = stderr.slice(-2000);
    });
    const timer = setTimeout(() => {
      child.unref();
      resolve();
    }, 10000);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(AppError.internal(`打开文件失败: ${error.message}`));
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve();
        return;
      }
      const detail = stderr.trim();
      reject(
        AppError.internal(
          detail
            ? `打开文件失败: ${detail.slice(0, 300)}`
            : `打开文件失败（退出码 ${code ?? "unknown"}）`,
        ),
      );
    });
  });
}

export async function openSessionFileWithSystemProgram(
  workspaceDirectory: string,
  filePath: string,
  mode: SessionFileOpenMode = "default",
): Promise<void> {
  const { resolved } = resolveSessionFilePath(workspaceDirectory, filePath);
  if (process.platform === "win32") {
    if (mode === "reveal") {
      await launchDetached("explorer.exe", ["/select,", resolved]);
      return;
    }
    if (mode === "openWith") {
      await launchDetached("rundll32.exe", [
        "shell32.dll,OpenAs_RunDLL",
        resolved,
      ]);
      return;
    }
    await launchAndWait(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Start-Process -FilePath $env:HIPS_OPEN_PATH -ErrorAction Stop",
      ],
      { HIPS_OPEN_PATH: resolved },
    );
    return;
  }
  if (process.platform === "darwin") {
    if (mode === "reveal") {
      await launchDetached("open", ["-R", resolved]);
      return;
    }
    await launchDetached("open", [resolved]);
    return;
  }
  if (mode === "reveal") {
    await launchDetached("xdg-open", [path.dirname(resolved)]);
    return;
  }
  await launchDetached("xdg-open", [resolved]);
}

export function createPreviewTicket(
  secret: Buffer,
  sessionId: string,
  relativePath: string,
): string {
  const payload = Buffer.from(
    JSON.stringify({
      sid: sessionId,
      path: relativePath,
      exp: Date.now() + PREVIEW_TICKET_TTL_MS,
    }),
    "utf8",
  ).toString("base64url");
  const signature = crypto
    .createHmac("sha256", secret)
    .update(payload)
    .digest("base64url");
  return `${payload}.${signature}`;
}

export function verifyPreviewTicket(
  secret: Buffer,
  ticket: string,
): { sessionId: string; path: string } {
  const parts = typeof ticket === "string" ? ticket.split(".") : [];
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw AppError.unauthorized("预览票据无效");
  }
  const [payload, signature] = parts;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(payload)
    .digest("base64url");
  const actualBuffer = Buffer.from(signature, "utf8");
  const expectedBuffer = Buffer.from(expected, "utf8");
  if (
    actualBuffer.length !== expectedBuffer.length ||
    !crypto.timingSafeEqual(actualBuffer, expectedBuffer)
  ) {
    throw AppError.unauthorized("预览票据无效");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    throw AppError.unauthorized("预览票据无效");
  }
  if (!parsed || typeof parsed !== "object") {
    throw AppError.unauthorized("预览票据无效");
  }
  const record = parsed as Record<string, unknown>;
  if (
    typeof record.sid !== "string" ||
    typeof record.path !== "string" ||
    typeof record.exp !== "number"
  ) {
    throw AppError.unauthorized("预览票据无效");
  }
  if (record.exp < Date.now()) {
    throw AppError.unauthorized("预览票据已过期");
  }
  return { sessionId: record.sid, path: record.path };
}

export function buildPreviewInfo(
  secret: Buffer,
  sessionId: string,
  content: PreviewFileContent,
): PreviewFileInfo {
  const ticket = createPreviewTicket(secret, sessionId, content.relativePath);
  return {
    url: `/v2/preview?ticket=${encodeURIComponent(ticket)}`,
    path: content.relativePath,
    name: content.fileName,
  };
}
