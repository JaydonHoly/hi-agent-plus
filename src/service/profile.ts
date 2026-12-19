import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "../shared/fs.js";
import { hipsPaths, type HipsPaths } from "../shared/paths.js";
import {
  MODEL_PROVIDERS,
  type ModelConfigView,
  type ModelProvider,
  type UpdateModelConfigRequest,
} from "../shared/protocol.js";
import { writeBuiltinSkill } from "./builtin-skill.js";

export { MODEL_PROVIDERS, type ModelProvider };

export const DEFAULT_MODEL_PROVIDER: ModelProvider = "openai-compatible";
export const DEFAULT_MODEL_BASE_URL = "https://api.deepseek.com/v1";
export const DEFAULT_MODEL_NAME = "deepseek-chat";

export interface InitProfileInput {
  provider: ModelProvider;
  baseUrl: string;
  model: string;
  apiKey?: string;
}

interface ParsedModelConfig {
  provider: ModelProvider;
  baseUrl: string;
  model: string;
  apiKey: string;
}

export class ModelConfigInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelConfigInputError";
  }
}

const MODEL_SECTION_HEADER =
  /^\[\s*(?:model|"model"|'model')\s*\.\s*(?:default|"default"|'default')\s*\]\s*(?:#.*)?$/;
const SIMPLE_KEY = String.raw`(?:[A-Za-z0-9_-]+|"(?:\\.|[^"\\])*"|'[^']*')`;
const KEY_ASSIGN = new RegExp(
  `^[ \\t]*(${SIMPLE_KEY}(?:[ \\t]*\\.[ \\t]*${SIMPLE_KEY})*)[ \\t]*=[ \\t]*`,
);
type ModelKey = "provider" | "base_url" | "model" | "api_key";

function isModelHeader(line: string): boolean {
  return MODEL_SECTION_HEADER.test(line.trim());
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

export function validateModelEndpoint(input: {
  provider: string;
  baseUrl: string;
}): { provider: ModelProvider; baseUrl: string } {
  if (!(MODEL_PROVIDERS as readonly string[]).includes(input.provider)) {
    throw new ModelConfigInputError(
      `不支持的模型协议: ${String(input.provider)}（可选 openai-compatible、anthropic）`,
    );
  }
  const baseUrlRaw = input.baseUrl.trim();
  if (!baseUrlRaw) throw new ModelConfigInputError("base-url 不能为空");
  let parsed: URL;
  try {
    parsed = new URL(baseUrlRaw);
  } catch {
    throw new ModelConfigInputError(`base-url 不是合法 URL: ${baseUrlRaw}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ModelConfigInputError("base-url 只支持 http 或 https");
  }
  if (!parsed.hostname) throw new ModelConfigInputError("base-url 缺少主机名");
  if (parsed.username || parsed.password) {
    throw new ModelConfigInputError("base-url 不得包含用户名或密码");
  }
  if (parsed.search || parsed.hash) {
    throw new ModelConfigInputError("base-url 不得包含查询参数或片段");
  }
  return {
    provider: input.provider as ModelProvider,
    baseUrl: baseUrlRaw.replace(/\/+$/, ""),
  };
}

function validateModelFields(input: {
  provider: string;
  baseUrl: string;
  model: string;
}): { provider: ModelProvider; baseUrl: string; model: string } {
  const endpoint = validateModelEndpoint(input);
  const model = input.model.trim();
  if (!model) throw new ModelConfigInputError("model 不能为空");
  return { ...endpoint, model };
}

function validateInput(input: InitProfileInput): Required<InitProfileInput> {
  return {
    ...validateModelFields(input),
    apiKey: (input.apiKey ?? "").trim(),
  };
}

function decodeBasicString(source: string, start: number, end: number, multiline: boolean): string {
  let out = "";
  for (let index = start; index < end; index += 1) {
    const char = source[index]!;
    if (char !== "\\") {
      out += char;
      continue;
    }
    if (multiline) {
      let next = index + 1;
      while (next < end && (source[next] === " " || source[next] === "\t")) next += 1;
      if (source[next] === "\n" || source[next] === "\r") {
        while (
          next < end &&
          (source[next] === " " ||
            source[next] === "\t" ||
            source[next] === "\n" ||
            source[next] === "\r")
        ) {
          next += 1;
        }
        index = next - 1;
        continue;
      }
    }
    index += 1;
    if (index >= end) throw new Error("config.toml 中的模型配置转义不完整");
    const escape = source[index]!;
    switch (escape) {
      case "b":
        out += "\b";
        break;
      case "t":
        out += "\t";
        break;
      case "n":
        out += "\n";
        break;
      case "f":
        out += "\f";
        break;
      case "r":
        out += "\r";
        break;
      case '"':
        out += '"';
        break;
      case "\\":
        out += "\\";
        break;
      case "u":
      case "U": {
        const length = escape === "u" ? 4 : 8;
        const hex = source.slice(index + 1, index + 1 + length);
        if (hex.length !== length || !/^[0-9a-fA-F]+$/.test(hex)) {
          throw new Error("config.toml 中的模型配置 Unicode 转义不合法");
        }
        const codePoint = Number.parseInt(hex, 16);
        if (codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
          throw new Error("config.toml 中的模型配置 Unicode 转义不合法");
        }
        out += String.fromCodePoint(codePoint);
        index += length;
        break;
      }
      default:
        throw new Error(`config.toml 中的模型配置包含不支持的转义: \\${escape}`);
    }
  }
  return out;
}

function parseTomlStringAt(source: string, start: number): { value: string; end: number } {
  if (source.startsWith('"""', start)) {
    let index = start + 3;
    if (source[index] === "\r" && source[index + 1] === "\n") index += 2;
    else if (source[index] === "\n") index += 1;
    const contentStart = index;
    let contentEnd = -1;
    let end = -1;
    while (index < source.length) {
      if (source[index] === "\\") {
        index += source[index + 1] === "\r" && source[index + 2] === "\n" ? 3 : 2;
        continue;
      }
      if (source[index] === '"') {
        let quotes = 0;
        while (source[index + quotes] === '"') quotes += 1;
        if (quotes >= 3) {
          contentEnd = index + quotes - 3;
          end = index + quotes;
          break;
        }
        index += quotes;
        continue;
      }
      index += 1;
    }
    if (contentEnd < 0) throw new Error("config.toml 中的模型配置字符串未闭合");
    return { value: decodeBasicString(source, contentStart, contentEnd, true), end };
  }
  if (source.startsWith("'''", start)) {
    let index = start + 3;
    if (source[index] === "\r" && source[index + 1] === "\n") index += 2;
    else if (source[index] === "\n") index += 1;
    const contentStart = index;
    let contentEnd = -1;
    let end = -1;
    while (index < source.length) {
      if (source[index] === "'") {
        let quotes = 0;
        while (source[index + quotes] === "'") quotes += 1;
        if (quotes >= 3) {
          contentEnd = index + quotes - 3;
          end = index + quotes;
          break;
        }
        index += quotes;
        continue;
      }
      index += 1;
    }
    if (contentEnd < 0) throw new Error("config.toml 中的模型配置字符串未闭合");
    return { value: source.slice(contentStart, contentEnd), end };
  }
  if (source[start] === '"') {
    let index = start + 1;
    while (index < source.length) {
      const char = source[index]!;
      if (char === "\n" || char === "\r") {
        throw new Error("config.toml 中的模型配置字符串未闭合");
      }
      if (char === "\\") {
        index += 2;
        continue;
      }
      if (char === '"') {
        return { value: decodeBasicString(source, start + 1, index, false), end: index + 1 };
      }
      index += 1;
    }
    throw new Error("config.toml 中的模型配置字符串未闭合");
  }
  if (source[start] === "'") {
    let index = start + 1;
    while (index < source.length) {
      const char = source[index]!;
      if (char === "\n" || char === "\r") {
        throw new Error("config.toml 中的模型配置字符串未闭合");
      }
      if (char === "'") {
        return { value: source.slice(start + 1, index), end: index + 1 };
      }
      index += 1;
    }
    throw new Error("config.toml 中的模型配置字符串未闭合");
  }
  throw new Error("config.toml 中的模型配置值不是字符串");
}

function lineAfterOffset(
  lines: string[],
  lineOffsets: number[],
  endOffset: number,
  currentIndex: number,
): number {
  let next = currentIndex + 1;
  while (next < lines.length && lineOffsets[next]! <= endOffset) next += 1;
  return next;
}

function decodeSimpleKey(raw: string): string | null {
  const trimmed = raw.trim();
  if (/^[A-Za-z0-9_-]+$/.test(trimmed)) return trimmed;
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    try {
      const parsed = parseTomlStringAt(trimmed, 0);
      if (parsed.end === trimmed.length) return parsed.value;
    } catch {
      return null;
    }
  }
  return null;
}

function skipTomlValue(source: string, start: number): number {
  let index = start;
  let square = 0;
  let curly = 0;
  while (index < source.length) {
    const char = source[index]!;
    if (char === '"' || char === "'") {
      index = parseTomlStringAt(source, index).end;
      continue;
    }
    if (char === "#") {
      while (index < source.length && source[index] !== "\n") index += 1;
      continue;
    }
    if (char === "[") square += 1;
    else if (char === "]") {
      if (square > 0) square -= 1;
    } else if (char === "{") curly += 1;
    else if (char === "}") {
      if (curly > 0) curly -= 1;
    } else if (char === "\n" && square === 0 && curly === 0) {
      return index;
    }
    index += 1;
  }
  return index;
}

function findModelHeaderLine(
  normalized: string,
  lines: string[],
  lineOffsets: number[],
): number {
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      index += 1;
      continue;
    }
    if (trimmed.startsWith("[")) {
      if (isModelHeader(line)) return index;
      index += 1;
      continue;
    }
    const match = KEY_ASSIGN.exec(line);
    if (match) {
      const valueStart = lineOffsets[index]! + match[0].length;
      const end = skipTomlValue(normalized, valueStart);
      index = lineAfterOffset(lines, lineOffsets, end, index);
      continue;
    }
    index += 1;
  }
  return -1;
}

function scanModelSection(content: string): {
  normalized: string;
  headerEnd: number;
  entries: Array<{ key: ModelKey; value: string; valueStart: number; valueEnd: number }>;
} {
  const normalized = content.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const lineOffsets: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineOffsets.push(offset);
    offset += line.length + 1;
  }
  const startLine = findModelHeaderLine(normalized, lines, lineOffsets);
  if (startLine < 0) throw new Error("config.toml 缺少 [model.default] 配置段");
  const headerEnd = lineOffsets[startLine]! + (lines[startLine]?.length ?? 0);
  const knownKeys = new Set<ModelKey>(["provider", "base_url", "model", "api_key"]);
  const entries: Array<{ key: ModelKey; value: string; valueStart: number; valueEnd: number }> = [];
  let index = startLine + 1;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      index += 1;
      continue;
    }
    if (trimmed.startsWith("[")) break;
    const match = KEY_ASSIGN.exec(line);
    if (!match?.[1]) {
      index += 1;
      continue;
    }
    const key = decodeSimpleKey(match[1]);
    const isKnown = key !== null && knownKeys.has(key as ModelKey);
    const valueStart = lineOffsets[index]! + match[0].length;
    if (isKnown) {
      const parsed = parseTomlStringAt(normalized, valueStart);
      entries.push({
        key: key as ModelKey,
        value: parsed.value,
        valueStart,
        valueEnd: parsed.end,
      });
      index = lineAfterOffset(lines, lineOffsets, parsed.end, index);
      continue;
    }
    const end = skipTomlValue(normalized, valueStart);
    index = lineAfterOffset(lines, lineOffsets, end, index);
  }
  return { normalized, headerEnd, entries };
}

function parseModelConfig(content: string): ParsedModelConfig {
  const values: Partial<Record<ModelKey, string>> = {};
  for (const entry of scanModelSection(content).entries) {
    values[entry.key] = entry.value;
  }
  const provider = values.provider;
  const baseUrl = values.base_url;
  const model = values.model;
  const apiKey = values.api_key ?? "";
  if (provider === undefined || baseUrl === undefined || model === undefined) {
    throw new Error("config.toml 缺少模型配置字段");
  }
  if (!(MODEL_PROVIDERS as readonly string[]).includes(provider)) {
    throw new Error(`config.toml 使用不支持的模型协议: ${provider}`);
  }
  return { provider: provider as ModelProvider, baseUrl, model, apiKey };
}

function replaceModelSection(content: string, next: ParsedModelConfig): string {
  const crlf = content.includes("\r\n");
  const values: Record<ModelKey, string> = {
    provider: tomlString(next.provider),
    base_url: tomlString(next.baseUrl),
    model: tomlString(next.model),
    api_key: tomlString(next.apiKey),
  };
  const scanned = scanModelSection(content);
  const existing = new Set(scanned.entries.map((entry) => entry.key));
  let updated = scanned.normalized;
  const sorted = [...scanned.entries].sort((left, right) => right.valueStart - left.valueStart);
  for (const entry of sorted) {
    updated =
      updated.slice(0, entry.valueStart) +
      values[entry.key] +
      updated.slice(entry.valueEnd);
  }
  const missing = (Object.keys(values) as ModelKey[])
    .filter((key) => !existing.has(key))
    .map((key) => `${key} = ${values[key]}`);
  if (missing.length > 0) {
    updated =
      updated.slice(0, scanned.headerEnd) +
      "\n" +
      missing.join("\n") +
      updated.slice(scanned.headerEnd);
  }
  if (!updated.endsWith("\n")) updated += "\n";
  return crlf ? updated.replace(/\n/g, "\r\n") : updated;
}

export function readModelConfig(home: string): ModelConfigView {
  const paths = hipsPaths(home);
  let content: string;
  try {
    content = fs.readFileSync(paths.configFile, "utf8");
  } catch {
    throw new Error(`无法读取模型配置: ${paths.configFile}`);
  }
  const parsed = parseModelConfig(content);
  return {
    provider: parsed.provider,
    baseUrl: parsed.baseUrl,
    model: parsed.model,
    apiKeyConfigured: parsed.apiKey.trim().length > 0,
    configPath: paths.configFile,
  };
}

export function readModelSecret(home: string): {
  provider: ModelProvider;
  baseUrl: string;
  apiKey: string;
} {
  const paths = hipsPaths(home);
  let content: string;
  try {
    content = fs.readFileSync(paths.configFile, "utf8");
  } catch {
    throw new Error(`无法读取模型配置: ${paths.configFile}`);
  }
  const parsed = parseModelConfig(content);
  return { provider: parsed.provider, baseUrl: parsed.baseUrl, apiKey: parsed.apiKey };
}

export function updateModelConfig(
  home: string,
  input: UpdateModelConfigRequest,
): ModelConfigView {
  const fields = validateModelFields(input);
  if (input.clearApiKey && input.apiKey !== undefined && input.apiKey.trim().length > 0) {
    throw new ModelConfigInputError("apiKey 与 clearApiKey 不能同时使用");
  }
  const paths = hipsPaths(home);
  let content: string;
  try {
    content = fs.readFileSync(paths.configFile, "utf8");
  } catch {
    throw new Error(`无法读取模型配置: ${paths.configFile}`);
  }
  const current = parseModelConfig(content);
  const apiKey = input.clearApiKey
    ? ""
    : input.apiKey !== undefined && input.apiKey.trim().length > 0
      ? input.apiKey.trim()
      : current.apiKey;
  const nextContent = replaceModelSection(content, { ...fields, apiKey });
  writeFileAtomic(paths.configFile, nextContent);
  return {
    ...fields,
    apiKeyConfigured: apiKey.length > 0,
    configPath: paths.configFile,
  };
}

export function isProfileInitialized(home: string): boolean {
  try {
    return fs.statSync(hipsPaths(home).configFile).isFile();
  } catch {
    return false;
  }
}

export function ensureDefaultProfile(home: string): HipsPaths {
  if (isProfileInitialized(home)) return ensureLayout(home);
  try {
    return initProfile(home, {
      provider: DEFAULT_MODEL_PROVIDER,
      baseUrl: DEFAULT_MODEL_BASE_URL,
      model: DEFAULT_MODEL_NAME,
      apiKey: "",
    });
  } catch (error) {
    if (isProfileInitialized(home)) return ensureLayout(home);
    throw error;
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
