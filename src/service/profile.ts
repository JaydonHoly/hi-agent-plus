import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { hipsPaths, type HipsPaths } from "../shared/paths.js";
import { writeBuiltinSkill } from "./builtin-skill.js";

export const MODEL_PROVIDERS = ["openai-compatible", "anthropic"] as const;
export type ModelProvider = (typeof MODEL_PROVIDERS)[number];

export interface InitProfileInput {
  provider: ModelProvider;
  baseUrl: string;
  model: string;
  apiKey?: string;
}

function tomlString(value: string): string {
  let out = '"';
  for (const char of value) {
    switch (char) {
      case "\\":
        out += "\\\\";
        break;
      case '"':
        out += '\\"';
        break;
      case "\n":
        out += "\\n";
        break;
      case "\r":
        out += "\\r";
        break;
      case "\t":
        out += "\\t";
        break;
      case "\b":
        out += "\\b";
        break;
      case "\f":
        out += "\\f";
        break;
      default: {
        const code = char.codePointAt(0) ?? 0;
        out += code < 0x20 || code === 0x7f ? `\\u${code.toString(16).padStart(4, "0")}` : char;
      }
    }
  }
  return `${out}"`;
}

function validateInput(input: InitProfileInput): InitProfileInput {
  const provider = input.provider;
  if (!MODEL_PROVIDERS.includes(provider)) {
    throw new Error(`不支持的模型协议: ${String(provider)}（可选 openai-compatible、anthropic）`);
  }
  const baseUrlRaw = input.baseUrl.trim();
  if (!baseUrlRaw) throw new Error("base-url 不能为空");
  let parsed: URL;
  try {
    parsed = new URL(baseUrlRaw);
  } catch {
    throw new Error(`base-url 不是合法 URL: ${baseUrlRaw}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("base-url 只支持 http 或 https");
  }
  if (!parsed.hostname) throw new Error("base-url 缺少主机名");
  if (parsed.username || parsed.password) throw new Error("base-url 不得包含用户名或密码");
  if (parsed.search || parsed.hash) throw new Error("base-url 不得包含查询参数或片段");
  const baseUrl = baseUrlRaw.replace(/\/+$/, "");
  const model = input.model.trim();
  if (!model) throw new Error("model 不能为空");
  const apiKey = (input.apiKey ?? "").trim();
  return { provider, baseUrl, model, apiKey };
}

export function isProfileInitialized(home: string): boolean {
  try {
    return fs.statSync(hipsPaths(home).configFile).isFile();
  } catch {
    return false;
  }
}

export function ensureLayout(home: string): HipsPaths {
  const paths = hipsPaths(home);
  for (const dir of [
    paths.home,
    paths.skillsDir,
    paths.workspaceDir,
    paths.logsDir,
    paths.runDir,
    paths.appDir,
    paths.sessionMetaDir,
  ]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  writeBuiltinSkill(paths);
  return paths;
}

export function initProfile(home: string, input: InitProfileInput): HipsPaths {
  const paths = hipsPaths(home);
  if (fs.existsSync(paths.configFile)) {
    throw new Error(`已初始化: ${paths.configFile} 已存在。如需重建，请先手动备份并删除该文件`);
  }
  const valid = validateInput(input);
  ensureLayout(home);
  const lines = [
    "# hi-agent-plus 模型配置。由 `hips init` 创建。",
    "# 修改本文件后，用 `hips restart` 或重启本地服务使其生效。",
    "# 本文件含明文 api_key。不要提交到版本库。",
    "version = 1",
    "",
    "[agent]",
    'model = "default"',
    "",
    "[model.default]",
    `provider = ${tomlString(valid.provider)}`,
    `base_url = ${tomlString(valid.baseUrl)}`,
    `model = ${tomlString(valid.model)}`,
    `api_key = ${tomlString(valid.apiKey ?? "")}`,
    "",
  ];
  writeConfigExclusive(paths.configFile, lines.join("\n"));
  return paths;
}

function writeConfigExclusive(configFile: string, content: string): void {
  const temp = path.join(
    path.dirname(configFile),
    `.${path.basename(configFile)}.${process.pid}.${randomUUID()}.tmp`,
  );
  try {
    fs.writeFileSync(temp, content, { encoding: "utf8", mode: 0o600 });
    try {
      fs.linkSync(temp, configFile);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw new Error(`已初始化: ${configFile} 已存在。如需重建，请先手动备份并删除该文件`);
      }
      throw error;
    }
  } finally {
    try {
      fs.unlinkSync(temp);
    } catch {
      // Ignore cleanup failure.
    }
  }
}
