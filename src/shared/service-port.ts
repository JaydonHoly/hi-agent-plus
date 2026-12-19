import fs from "node:fs";
import net from "node:net";
import { writeFileAtomic } from "./fs.js";
import type { HipsPaths } from "./paths.js";

export function isValidServicePort(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 65535;
}

export function readServicePort(paths: HipsPaths): number | null {
  let text: string;
  try {
    text = fs.readFileSync(paths.servicePortFile, "utf8").trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`无法读取端口记录 ${paths.servicePortFile}: ${(error as Error).message}`);
  }
  const value = Number(text);
  if (!/^\d+$/.test(text) || !isValidServicePort(value)) {
    throw new Error(
      `端口记录文件无效: ${paths.servicePortFile}。请删除该文件，或运行 hips serve --port <其他端口> 更换端口。`,
    );
  }
  return value;
}

export function writeServicePort(paths: HipsPaths, port: number): void {
  writeFileAtomic(paths.servicePortFile, `${port}\n`);
}

export function checkServicePort(
  port: number,
): Promise<{ ok: true } | { ok: false; code: string | undefined }> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", (error: NodeJS.ErrnoException) => {
      resolve({ ok: false, code: error.code });
    });
    server.listen(port, "127.0.0.1", () => {
      server.close(() => resolve({ ok: true }));
    });
  });
}

export function servicePortErrorMessage(port: number, code?: string): string {
  if (code === "EADDRINUSE") {
    return `端口 ${port} 已被占用，无法启动本地服务。请关闭占用该端口的进程，或运行 hips serve --port <其他端口> 更换端口。`;
  }
  return `端口 ${port} 不可用${code ? `（${code}）` : ""}，无法启动本地服务。请运行 hips serve --port <其他端口> 更换端口。`;
}
