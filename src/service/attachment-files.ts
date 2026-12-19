import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { AppError } from "../shared/errors.js";
import type { HipsPaths } from "../shared/paths.js";

const MIME_BY_EXTENSION: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".ts": "text/plain; charset=utf-8",
  ".py": "text/plain; charset=utf-8",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
};

export interface AttachmentContent {
  bytes: Buffer;
  contentType: string;
  fileName: string;
}

function realPathWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative.length > 0 &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

export function resolveAttachmentPath(paths: HipsPaths, artifact: string): string {
  if (typeof artifact !== "string" || !artifact.trim() || !path.isAbsolute(artifact)) {
    throw AppError.invalidRequest("附件路径不合法");
  }
  const root = path.resolve(paths.dataDir, "attachments");
  const resolved = path.resolve(artifact);
  if (!realPathWithin(root, resolved)) {
    throw AppError.invalidRequest("附件路径不合法");
  }
  try {
    fs.lstatSync(resolved);
  } catch {
    throw AppError.notFound("附件不存在");
  }
  let realRoot: string;
  let realTarget: string;
  try {
    realRoot = fs.realpathSync(root);
    realTarget = fs.realpathSync(resolved);
  } catch {
    throw AppError.invalidRequest("附件不是有效文件");
  }
  if (!realPathWithin(realRoot, realTarget)) {
    throw AppError.invalidRequest("附件路径不合法");
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(realTarget);
  } catch {
    throw AppError.notFound("附件不存在");
  }
  if (!stat.isFile()) throw AppError.invalidRequest("附件不是有效文件");
  return realTarget;
}

export function readAttachmentContent(paths: HipsPaths, artifact: string): AttachmentContent {
  const resolved = resolveAttachmentPath(paths, artifact);
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(resolved);
  } catch {
    throw AppError.notFound("附件不存在");
  }
  const extension = path.extname(resolved).toLowerCase();
  return {
    bytes,
    contentType: MIME_BY_EXTENSION[extension] ?? "application/octet-stream",
    fileName: path.basename(resolved),
  };
}

export async function openAttachmentWithSystemProgram(
  paths: HipsPaths,
  artifact: string,
): Promise<void> {
  const resolved = resolveAttachmentPath(paths, artifact);
  if (process.platform === "win32") {
    await new Promise<void>((resolve, reject) => {
      let stderr = "";
      const child = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "Start-Process -FilePath $env:HIPS_ATTACHMENT_PATH",
        ],
        {
          env: { ...process.env, HIPS_ATTACHMENT_PATH: resolved },
          stdio: ["ignore", "ignore", "pipe"],
          windowsHide: true,
        },
      );
      child.stderr?.on("data", (chunk: Buffer | string) => {
        if (stderr.length < 2000) stderr += chunk.toString();
      });
      child.once("error", (error) => {
        reject(AppError.internal(`打开附件失败: ${error.message}`));
      });
      child.once("close", (code) => {
        if (code === 0) {
          resolve();
          return;
        }
        reject(AppError.internal(`打开附件失败: ${stderr.trim() || `退出码 ${code}`}`));
      });
    });
    return;
  }
  const command = process.platform === "darwin" ? "open" : "xdg-open";
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, [resolved], {
      detached: true,
      stdio: "ignore",
    });
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
    child.once("error", (error) => {
      reject(AppError.internal(`打开附件失败: ${error.message}`));
    });
  });
}
