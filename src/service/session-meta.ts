import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { AppError } from "../shared/errors.js";
import { writeFileAtomic } from "../shared/fs.js";
import type { Logger } from "../shared/log.js";
import { isValidSessionId, resolveUserPath, sessionMetaFile, type HipsPaths } from "../shared/paths.js";
import { MAX_SESSION_TITLE_LENGTH, type SessionMeta } from "../shared/protocol.js";

export interface CreateSessionInput {
  title?: string;
  cwd?: string;
}

const DEFAULT_TITLE = "新会话";

function normalizeTitle(title: string | undefined): string {
  const value = (title ?? "").trim();
  if (!value) return DEFAULT_TITLE;
  if (value.length > MAX_SESSION_TITLE_LENGTH) {
    throw AppError.invalidRequest(`会话标题不得超过 ${MAX_SESSION_TITLE_LENGTH} 个字符`);
  }
  return value;
}

function assertSessionId(id: string): void {
  if (!isValidSessionId(id)) {
    throw AppError.invalidRequest("会话 ID 不合法");
  }
}

function parseMeta(text: string, expectedId: string): SessionMeta {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("会话元数据不是合法 JSON");
  }
  if (!value || typeof value !== "object") throw new Error("会话元数据格式错误");
  const meta = value as Partial<SessionMeta>;
  if (
    meta.schemaVersion !== 1 ||
    meta.id !== expectedId ||
    typeof meta.title !== "string" ||
    typeof meta.workingDirectory !== "string" ||
    typeof meta.createdAt !== "string" ||
    typeof meta.updatedAt !== "string"
  ) {
    throw new Error("会话元数据字段不完整");
  }
  return {
    schemaVersion: 1,
    id: meta.id,
    title: meta.title,
    workingDirectory: meta.workingDirectory,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
  };
}

export class SessionMetaStore {
  constructor(
    private readonly paths: HipsPaths,
    private readonly logger: Logger,
    private readonly defaultWorkspaceDir: string = paths.workspaceDir,
  ) {}

  create(input: CreateSessionInput = {}): SessionMeta {
    const title = normalizeTitle(input.title);
    let workingDirectory: string;
    if (input.cwd === undefined) {
      workingDirectory = this.defaultWorkspaceDir;
    } else {
      if (!input.cwd.trim()) throw AppError.invalidRequest("工作目录不能为空");
      workingDirectory = resolveUserPath(input.cwd);
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(workingDirectory);
    } catch {
      throw AppError.invalidRequest(`工作目录不存在: ${workingDirectory}`);
    }
    if (!stat.isDirectory()) {
      throw AppError.invalidRequest(`工作目录不是目录: ${workingDirectory}`);
    }
    const now = new Date().toISOString();
    const meta: SessionMeta = {
      schemaVersion: 1,
      id: `s_${randomUUID().replaceAll("-", "")}`,
      title,
      workingDirectory,
      createdAt: now,
      updatedAt: now,
    };
    this.write(meta);
    return meta;
  }

  get(id: string): SessionMeta | null {
    assertSessionId(id);
    const file = sessionMetaFile(this.paths, id);
    let text: string;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw AppError.internal(`读取会话元数据失败: ${(error as Error).message}`);
    }
    try {
      return parseMeta(text, id);
    } catch (error) {
      this.logger.warn(`session meta corrupt: ${file}: ${(error as Error).message}`);
      throw AppError.internal(`会话元数据损坏: ${id}`);
    }
  }

  require(id: string): SessionMeta {
    const meta = this.get(id);
    if (!meta) throw AppError.notFound(`会话不存在: ${id}`);
    return meta;
  }

  list(): SessionMeta[] {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.paths.sessionMetaDir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw AppError.internal(`读取会话目录失败: ${(error as Error).message}`);
    }
    const metas: SessionMeta[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const id = entry.name.slice(0, -5);
      if (!isValidSessionId(id)) continue;
      const file = sessionMetaFile(this.paths, id);
      try {
        metas.push(parseMeta(fs.readFileSync(file, "utf8"), id));
      } catch (error) {
        this.logger.warn(`skip session meta ${file}: ${(error as Error).message}`);
      }
    }
    metas.sort(
      (left, right) =>
        right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id),
    );
    return metas;
  }

  rename(id: string, title: string): SessionMeta | null {
    assertSessionId(id);
    const normalizedTitle = normalizeTitle(title);
    if (!title.trim()) throw AppError.invalidRequest("会话标题不能为空");
    const meta = this.get(id);
    if (!meta) return null;
    meta.title = normalizedTitle;
    meta.updatedAt = new Date().toISOString();
    this.write(meta);
    return meta;
  }

  touch(id: string): SessionMeta | null {
    assertSessionId(id);
    const meta = this.get(id);
    if (!meta) return null;
    meta.updatedAt = new Date().toISOString();
    this.write(meta);
    return meta;
  }

  delete(id: string): void {
    assertSessionId(id);
    try {
      fs.unlinkSync(sessionMetaFile(this.paths, id));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw AppError.internal(`删除会话元数据失败: ${(error as Error).message}`);
      }
    }
  }

  private write(meta: SessionMeta): void {
    writeFileAtomic(
      sessionMetaFile(this.paths, meta.id),
      `${JSON.stringify(meta, null, 2)}\n`,
      0o600,
    );
  }
}
