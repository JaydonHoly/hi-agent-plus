import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { AppError } from "../shared/errors.js";
import { writeFileAtomic } from "../shared/fs.js";
import type { Logger } from "../shared/log.js";
import {
  isValidWorkspaceId,
  resolveUserPath,
  samePath,
  type HipsPaths,
} from "../shared/paths.js";
import {
  DEFAULT_WORKSPACE_ID,
  MAX_WORKSPACE_NAME_LENGTH,
  type WorkspaceMeta,
} from "../shared/protocol.js";

export interface CreateWorkspaceInput {
  name?: string;
  path: string;
}

export interface UpdateWorkspaceInput {
  name?: string;
  path?: string;
}

interface WorkspaceFile {
  schemaVersion: 1;
  workspaces: WorkspaceMeta[];
}

const DEFAULT_WORKSPACE_NAME = "默认目录";

function normalizeName(name: string | undefined): string {
  const value = (name ?? "").trim();
  if (value.length > MAX_WORKSPACE_NAME_LENGTH) {
    throw AppError.invalidRequest(`工作区名称不得超过 ${MAX_WORKSPACE_NAME_LENGTH} 个字符`);
  }
  return value;
}

function normalizeWorkspacePath(value: string): string {
  const raw = value.trim();
  if (!raw) throw AppError.invalidRequest("工作区路径不能为空");
  const resolved = resolveUserPath(raw);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw AppError.invalidRequest(`工作区路径不存在: ${resolved}`);
  }
  if (!stat.isDirectory()) {
    throw AppError.invalidRequest(`工作区路径不是目录: ${resolved}`);
  }
  return resolved;
}

function assertWorkspaceId(id: string): void {
  if (!isValidWorkspaceId(id)) throw AppError.invalidRequest("工作区 ID 不合法");
}

function parseWorkspace(value: unknown): WorkspaceMeta {
  if (!value || typeof value !== "object") throw new Error("工作区记录格式错误");
  const meta = value as Partial<WorkspaceMeta>;
  if (
    meta.schemaVersion !== 1 ||
    typeof meta.id !== "string" ||
    !isValidWorkspaceId(meta.id) ||
    typeof meta.name !== "string" ||
    typeof meta.path !== "string" ||
    typeof meta.createdAt !== "string"
  ) {
    throw new Error("工作区记录字段不完整");
  }
  return {
    schemaVersion: 1,
    id: meta.id,
    name: meta.name,
    path: meta.path,
    createdAt: meta.createdAt,
  };
}

export class WorkspaceStore {
  private workspaces: WorkspaceMeta[];

  constructor(
    private readonly paths: HipsPaths,
    private readonly logger: Logger,
  ) {
    this.workspaces = this.load();
  }

  list(): WorkspaceMeta[] {
    return this.workspaces.map((item) => ({ ...item }));
  }

  get(id: string): WorkspaceMeta | null {
    assertWorkspaceId(id);
    const found = this.workspaces.find((item) => item.id === id);
    return found ? { ...found } : null;
  }

  require(id: string): WorkspaceMeta {
    const found = this.get(id);
    if (!found) throw AppError.notFound(`工作区不存在: ${id}`);
    return found;
  }

  defaultWorkspace(): WorkspaceMeta {
    const found = this.workspaces.find((item) => item.id === DEFAULT_WORKSPACE_ID);
    if (!found) throw AppError.internal("默认工作区记录缺失");
    return { ...found };
  }

  findByPath(rawPath: string): WorkspaceMeta | null {
    const found = this.workspaces.find((item) => samePath(item.path, rawPath));
    return found ? { ...found } : null;
  }

  ensureForPath(rawPath: string): WorkspaceMeta {
    const normalized = normalizeWorkspacePath(rawPath);
    const existing = this.findByPath(normalized);
    if (existing) return existing;
    const meta: WorkspaceMeta = {
      schemaVersion: 1,
      id: this.newId(),
      name: "",
      path: normalized,
      createdAt: new Date().toISOString(),
    };
    this.workspaces.unshift(meta);
    this.save();
    return { ...meta };
  }

  create(input: CreateWorkspaceInput): WorkspaceMeta {
    const path = normalizeWorkspacePath(input.path);
    const name = normalizeName(input.name);
    if (this.findByPath(path)) {
      throw AppError.invalidRequest(`工作区路径已存在: ${path}`);
    }
    const meta: WorkspaceMeta = {
      schemaVersion: 1,
      id: this.newId(),
      name,
      path,
      createdAt: new Date().toISOString(),
    };
    this.workspaces.unshift(meta);
    this.save();
    return { ...meta };
  }

  update(id: string, input: UpdateWorkspaceInput): WorkspaceMeta {
    const index = this.workspaces.findIndex((item) => item.id === id);
    if (index < 0) throw AppError.notFound(`工作区不存在: ${id}`);
    if (input.name === undefined && input.path === undefined) {
      throw AppError.invalidRequest("至少需要修改 name 或 path");
    }
    const current = this.workspaces[index]!;
    let nextName = current.name;
    let nextPath = current.path;
    if (input.name !== undefined) nextName = normalizeName(input.name);
    if (input.path !== undefined) {
      nextPath = normalizeWorkspacePath(input.path);
      const duplicate = this.workspaces.find(
        (item) => item.id !== id && samePath(item.path, nextPath),
      );
      if (duplicate) throw AppError.invalidRequest(`工作区路径已存在: ${nextPath}`);
    }
    const next: WorkspaceMeta = { ...current, name: nextName, path: nextPath };
    this.workspaces[index] = next;
    this.save();
    return { ...next };
  }

  delete(id: string): boolean {
    if (id === DEFAULT_WORKSPACE_ID) {
      throw AppError.invalidRequest("默认工作区不能删除");
    }
    assertWorkspaceId(id);
    const index = this.workspaces.findIndex((item) => item.id === id);
    if (index < 0) return false;
    this.workspaces.splice(index, 1);
    this.save();
    return true;
  }

  reorder(ids: string[]): WorkspaceMeta[] {
    const unique = new Set(ids);
    if (unique.size !== ids.length) throw AppError.invalidRequest("工作区顺序包含重复 ID");
    if (ids.length !== this.workspaces.length) {
      throw AppError.invalidRequest("工作区顺序必须包含全部工作区");
    }
    const byId = new Map(this.workspaces.map((item) => [item.id, item]));
    const ordered: WorkspaceMeta[] = [];
    for (const id of ids) {
      if (!isValidWorkspaceId(id)) throw AppError.invalidRequest(`工作区 ID 不合法: ${id}`);
      const item = byId.get(id);
      if (!item) throw AppError.invalidRequest(`工作区不存在: ${id}`);
      ordered.push(item);
    }
    this.workspaces = ordered;
    this.save();
    return this.list();
  }

  private newId(): string {
    return `w_${randomUUID().replaceAll("-", "")}`;
  }

  private load(): WorkspaceMeta[] {
    let text: string;
    try {
      text = fs.readFileSync(this.paths.workspacesFile, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        const seeded = [this.defaultMeta()];
        this.workspaces = seeded;
        this.save();
        return seeded;
      }
      throw AppError.internal(`读取工作区数据失败: ${(error as Error).message}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw AppError.internal("工作区数据不是合法 JSON");
    }
    if (!parsed || typeof parsed !== "object") {
      throw AppError.internal("工作区数据格式错误");
    }
    const file = parsed as Partial<WorkspaceFile>;
    if (file.schemaVersion !== 1 || !Array.isArray(file.workspaces)) {
      throw AppError.internal("工作区数据字段不完整");
    }
    let workspaces: WorkspaceMeta[];
    try {
      workspaces = file.workspaces.map(parseWorkspace);
    } catch (error) {
      throw AppError.internal(`工作区数据损坏: ${(error as Error).message}`);
    }
    if (!workspaces.some((item) => item.id === DEFAULT_WORKSPACE_ID)) {
      workspaces.push(this.defaultMeta());
      this.workspaces = workspaces;
      this.save();
      this.logger.warn("workspaces store missing default workspace; restored");
      return workspaces;
    }
    return workspaces;
  }

  private defaultMeta(): WorkspaceMeta {
    return {
      schemaVersion: 1,
      id: DEFAULT_WORKSPACE_ID,
      name: DEFAULT_WORKSPACE_NAME,
      path: this.paths.workspaceDir,
      createdAt: new Date().toISOString(),
    };
  }

  private save(): void {
    const payload: WorkspaceFile = { schemaVersion: 1, workspaces: this.workspaces };
    writeFileAtomic(this.paths.workspacesFile, `${JSON.stringify(payload, null, 2)}\n`, 0o600);
  }
}
