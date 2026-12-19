import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface HipsPaths {
  readonly home: string;
  readonly configFile: string;
  readonly skillsDir: string;
  readonly workspaceDir: string;
  readonly dataDir: string;
  readonly logsDir: string;
  readonly agentLogFile: string;
  readonly appLogFile: string;
  readonly runDir: string;
  readonly hiboApiFile: string;
  readonly hiboLockFile: string;
  readonly serviceFile: string;
  readonly serviceLockFile: string;
  readonly appDir: string;
  readonly workspacesFile: string;
  readonly servicePortFile: string;
  readonly sessionMetaDir: string;
}

export const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

function expandHome(value: string): string {
  if (value === "~") return os.homedir();
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return path.join(os.homedir(), value.slice(2));
  }
  return value;
}

export function resolveHome(explicit?: string): string {
  const raw = explicit?.trim() || process.env.HIPS_HOME?.trim() || path.join(os.homedir(), ".hips");
  return path.resolve(expandHome(raw));
}

export function resolveUserPath(value: string, base = process.cwd()): string {
  return path.resolve(base, expandHome(value));
}

export function hipsPaths(home: string): HipsPaths {
  const root = path.resolve(home);
  const logsDir = path.join(root, "logs");
  const runDir = path.join(root, "run");
  const appDir = path.join(root, "app");
  return {
    home: root,
    configFile: path.join(root, "config.toml"),
    skillsDir: path.join(root, "skills"),
    workspaceDir: path.join(root, "workspace"),
    dataDir: path.join(root, "data"),
    logsDir,
    agentLogFile: path.join(logsDir, "agent.log"),
    appLogFile: path.join(logsDir, "app.log"),
    runDir,
    hiboApiFile: path.join(runDir, "api.json"),
    hiboLockFile: path.join(runDir, "agent.lock"),
    serviceFile: path.join(runDir, "service.json"),
    serviceLockFile: path.join(runDir, "service.lock"),
    appDir,
    workspacesFile: path.join(appDir, "workspaces.json"),
    servicePortFile: path.join(appDir, "service-port"),
    sessionMetaDir: path.join(appDir, "session-meta"),
  };
}

export function sessionMetaFile(paths: HipsPaths, id: string): string {
  return path.join(paths.sessionMetaDir, `${id}.json`);
}

export function isValidSessionId(id: string): boolean {
  return SESSION_ID_PATTERN.test(id);
}

export function isValidWorkspaceId(id: string): boolean {
  return SESSION_ID_PATTERN.test(id);
}

export function samePath(left: string, right: string): boolean {
  const normalize = (value: string): string => {
    const resolved = path.resolve(value);
    const trimmed = resolved.length > 1 ? resolved.replace(/[\\/]+$/, "") : resolved;
    return process.platform === "win32" ? trimmed.toLowerCase() : trimmed;
  };
  if (normalize(left) === normalize(right)) return true;
  try {
    const realLeft = fs.realpathSync.native(left);
    const realRight = fs.realpathSync.native(right);
    return normalize(realLeft) === normalize(realRight);
  } catch {
    return false;
  }
}
