import fs from "node:fs";
import path from "node:path";
import { AppError } from "../shared/errors.js";
import type { DirectoryEntry, DirectoryListing } from "../shared/protocol.js";

export function filesystemRoots(): string[] {
  if (process.platform !== "win32") return ["/"];
  const roots: string[] = [];
  for (let code = 65; code <= 90; code += 1) {
    const root = `${String.fromCharCode(code)}:\\`;
    try {
      if (fs.statSync(root).isDirectory()) roots.push(root);
    } catch {
      // Drive does not exist or is not accessible.
    }
  }
  return roots.length > 0 ? roots : ["C:\\"];
}

function isDirectoryEntry(entry: fs.Dirent, fullPath: string): boolean {
  if (entry.isDirectory()) return true;
  if (!entry.isSymbolicLink()) return false;
  try {
    return fs.statSync(fullPath).isDirectory();
  } catch {
    return false;
  }
}

export function listDirectories(inputPath?: string): DirectoryListing {
  const roots = filesystemRoots();
  if (inputPath === undefined) {
    return {
      path: "",
      parent: null,
      roots,
      entries: roots.map((root) => ({ name: root, path: root })),
    };
  }
  const raw = inputPath.trim();
  if (!raw || !path.isAbsolute(raw)) {
    throw AppError.invalidRequest("path 必须是已存在的绝对目录路径");
  }
  const target = path.resolve(raw);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(target);
  } catch {
    throw AppError.invalidRequest(`目录不存在: ${target}`);
  }
  if (!stat.isDirectory()) {
    throw AppError.invalidRequest(`路径不是目录: ${target}`);
  }
  let dirents: fs.Dirent[];
  try {
    dirents = fs.readdirSync(target, { withFileTypes: true });
  } catch (error) {
    throw AppError.invalidRequest(`无法读取目录: ${(error as Error).message}`);
  }
  const entries: DirectoryEntry[] = [];
  for (const entry of dirents) {
    const fullPath = path.join(target, entry.name);
    if (!isDirectoryEntry(entry, fullPath)) continue;
    entries.push({ name: entry.name, path: fullPath });
  }
  entries.sort((left, right) => left.name.localeCompare(right.name, "zh-CN"));
  const parentPath = path.dirname(target);
  return {
    path: target,
    parent: parentPath === target ? null : parentPath,
    roots,
    entries,
  };
}
