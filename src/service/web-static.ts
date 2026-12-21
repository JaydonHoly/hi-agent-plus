import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ServerResponse } from "node:http";
import { AppError } from "../shared/errors.js";

const BOOT_PLACEHOLDER = "__HIPS_BOOT_JSON__";
const DEFAULT_WEB_ROOT = fileURLToPath(new URL("../../web-dist/", import.meta.url));

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};

const STATIC_PREFIXES = ["/assets/"];
const STATIC_FILES = new Set(["/", "/index.html", "/hibo-icon.png"]);

export interface WebBootInfo {
  token: string;
  version: string;
  protocol: number;
}

export interface WebStaticOptions {
  boot: WebBootInfo;
  root?: string;
}

export interface WebStaticApp {
  matches(pathname: string): boolean;
  serve(res: ServerResponse, pathname: string): Promise<void>;
}

function bootScript(boot: WebBootInfo): string {
  return JSON.stringify(boot)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function resolveAsset(root: string, pathname: string): string {
  const relative = pathname === "/" ? "index.html" : pathname.slice(1);
  let decoded: string[];
  try {
    decoded = relative.split("/").map((part) => decodeURIComponent(part));
  } catch {
    throw AppError.invalidRequest("路径编码不合法");
  }
  if (
    decoded.some(
      (part) =>
        part === "" ||
        part === "." ||
        part === ".." ||
        part.includes("/") ||
        part.includes("\\") ||
        part.includes("\0"),
    )
  ) {
    throw AppError.invalidRequest("路径不合法");
  }
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, ...decoded);
  if (resolved !== resolvedRoot && !resolved.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw AppError.invalidRequest("路径不合法");
  }
  return resolved;
}

export function createWebStatic(options: WebStaticOptions): WebStaticApp {
  const root = options.root ?? DEFAULT_WEB_ROOT;

  return {
    matches(pathname) {
      return STATIC_FILES.has(pathname) || STATIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
    },

    async serve(res, pathname) {
      const filePath = resolveAsset(root, pathname);
      let bytes: Buffer;
      try {
        bytes = await fs.readFile(filePath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          throw AppError.notFound("静态资源不存在");
        }
        throw AppError.internal(`读取静态资源失败: ${(error as Error).message}`);
      }
      let payload = bytes;
      const extension = path.extname(filePath).toLowerCase();
      if (extension === ".html") {
        const template = bytes.toString("utf8");
        if (!template.includes(BOOT_PLACEHOLDER)) {
          throw AppError.internal("静态页面缺少启动占位符");
        }
        payload = Buffer.from(template.replace(BOOT_PLACEHOLDER, bootScript(options.boot)), "utf8");
      }
      res.writeHead(200, {
        "Content-Type": CONTENT_TYPES[extension] ?? "application/octet-stream",
        "Content-Length": payload.length,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(payload);
    },
  };
}
