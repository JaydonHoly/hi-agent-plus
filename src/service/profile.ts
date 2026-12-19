import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "../shared/fs.js";
import { hipsPaths, type HipsPaths } from "../shared/paths.js";
import {
  MODEL_PROVIDERS,
  THINKING_LEVELS,
  type ModelConfigView,
  type ModelProvider,
  type ThinkingLevel,
  type UpdateModelConfigRequest,
} from "../shared/protocol.js";
import { writeBuiltinSkill } from "./builtin-skill.js";

export { MODEL_PROVIDERS, THINKING_LEVELS, type ModelProvider, type ThinkingLevel };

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
  thinking: ThinkingLevel;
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
const COMPAT_SECTION_HEADER = /^\[\s*model\.default\.compat\s*\]\s*(?:#.*)?$/;
const BUDGET_SECTION_HEADER =
  /^\[\s*model\.default\.compat\.thinking_budget_map\s*\]\s*(?:#.*)?$/;
const EFFORT_MAP_SECTION_HEADER =
  /^\[\s*model\.default\.compat\.reasoning_effort_map\s*\]\s*(?:#.*)?$/;
const OPENAI_COMPAT_KEYS = [
  "thinking_format",
  "requires_reasoning_content",
  "requires_non_null_assistant_content",
  "supports_usage_in_streaming",
  "supports_finish_reason",
  "max_tokens_field",
] as const;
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
  startLine: number;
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
  return { normalized, headerEnd, startLine, entries };
}

function parseThinkingLevel(lines: string[], startLine: number): ThinkingLevel {
  let reasoning: boolean | null = null;
  let thinking: string | null = null;
  for (let index = startLine + 1; index < lines.length; index += 1) {
    const trimmed = lines[index]?.trim() ?? "";
    if (trimmed.startsWith("[")) break;
    if (!trimmed || trimmed.startsWith("#")) continue;
    const reasoningMatch = /^reasoning\s*=\s*(true|false)\s*(?:#.*)?$/.exec(trimmed);
    if (reasoningMatch?.[1]) {
      reasoning = reasoningMatch[1] === "true";
      continue;
    }
    const thinkingMatch = /^thinking\s*=\s*(.+)$/.exec(trimmed);
    if (thinkingMatch?.[1]) {
      try {
        thinking = parseTomlStringAt(thinkingMatch[1].trim(), 0).value;
      } catch {
        thinking = null;
      }
    }
  }
  if (
    reasoning === true &&
    thinking !== null &&
    (THINKING_LEVELS as readonly string[]).includes(thinking)
  ) {
    return thinking as ThinkingLevel;
  }
  return "off";
}

function parseModelConfig(content: string): ParsedModelConfig {
  const scanned = scanModelSection(content);
  const values: Partial<Record<ModelKey, string>> = {};
  for (const entry of scanned.entries) {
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
  return {
    provider: provider as ModelProvider,
    baseUrl,
    model,
    thinking: parseThinkingLevel(scanned.normalized.split("\n"), scanned.startLine),
    apiKey,
  };
}

function inferThinkingFormat(baseUrl: string): "openai" | "deepseek" | "qwen" | "zai" {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (host.includes("deepseek")) return "deepseek";
    if (host.includes("dashscope") || host.includes("aliyuncs")) return "qwen";
    if (host.includes("bigmodel") || host.includes("zhipu")) return "zai";
  } catch {
    // Fall back to the generic OpenAI thinking format.
  }
  return "openai";
}

function findSectionBounds(
  lines: string[],
  headerPattern: RegExp,
): { start: number; end: number } | null {
  const start = lines.findIndex((line) => headerPattern.test(line.trim()));
  if (start < 0) return null;
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (lines[index]?.trim().startsWith("[")) {
      end = index;
      break;
    }
  }
  return { start, end };
}

function editFlatSection(
  lines: string[],
  headerPattern: RegExp,
  headerLine: string,
  updates: Record<string, string | null>,
): string[] {
  const bounds = findSectionBounds(lines, headerPattern);
  if (!bounds) {
    const entries = Object.entries(updates)
      .filter(([, value]) => value !== null)
      .map(([key, value]) => `${key} = ${value}`);
    if (entries.length === 0) return lines;
    const next = [...lines];
    if (next.length > 0 && next.at(-1) !== "") next.push("");
    next.push(headerLine, ...entries, "");
    return next;
  }
  const { start, end } = bounds;
  const keys = Object.keys(updates);
  const seen = new Set<string>();
  const out = lines.slice(0, start + 1);
  for (let index = start + 1; index < end; index += 1) {
    const line = lines[index] ?? "";
    const match = /^\s*([A-Za-z0-9_-]+)\s*=/.exec(line);
    if (match?.[1] && keys.includes(match[1])) {
      seen.add(match[1]);
      const value = updates[match[1]];
      if (value !== null) out.push(`${match[1]} = ${value}`);
      continue;
    }
    out.push(line);
  }
  const missing = Object.entries(updates)
    .filter(([key, value]) => !seen.has(key) && value !== null)
    .map(([key, value]) => `${key} = ${value}`);
  if (missing.length > 0) {
    let insertAt = out.length;
    while (insertAt > start + 1 && out[insertAt - 1]?.trim() === "") insertAt -= 1;
    out.splice(insertAt, 0, ...missing);
  }
  const hasEntry = out
    .slice(start + 1)
    .some((line) => line.trim() && !line.trim().startsWith("#"));
  if (!hasEntry) out.splice(start, 1);
  out.push(...lines.slice(end));
  return out;
}

function removeSection(lines: string[], headerPattern: RegExp): string[] {
  const bounds = findSectionBounds(lines, headerPattern);
  if (!bounds) return lines;
  return [...lines.slice(0, bounds.start), ...lines.slice(bounds.end)];
}

function parseMaxTokens(lines: string[]): number | null {
  const bounds = findSectionBounds(lines, MODEL_SECTION_HEADER);
  if (!bounds) return null;
  for (let index = bounds.start + 1; index < bounds.end; index += 1) {
    const match = /^\s*max_tokens\s*=\s*(\d+)\s*(?:#.*)?$/.exec(lines[index] ?? "");
    if (match?.[1]) {
      const value = Number.parseInt(match[1], 10);
      if (Number.isFinite(value)) return value;
    }
  }
  return null;
}

function applyThinkingConfig(
  normalized: string,
  provider: ModelProvider,
  baseUrl: string,
  thinking: ThinkingLevel,
): string {
  let lines = normalized.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const existingMaxTokens = parseMaxTokens(lines);
  lines = editFlatSection(lines, MODEL_SECTION_HEADER, "[model.default]", {
    reasoning: thinking === "off" ? null : "true",
    thinking: thinking === "off" ? null : tomlString(thinking),
  });
  lines = removeSection(lines, BUDGET_SECTION_HEADER);
  lines = removeSection(lines, EFFORT_MAP_SECTION_HEADER);
  if (thinking === "off") {
    const removals: Record<string, string | null> = { anthropic_thinking: null };
    for (const key of OPENAI_COMPAT_KEYS) removals[key] = null;
    lines = editFlatSection(lines, COMPAT_SECTION_HEADER, "[model.default.compat]", removals);
  } else if (provider === "anthropic") {
    const removals: Record<string, string | null> = { anthropic_thinking: '"budget"' };
    for (const key of OPENAI_COMPAT_KEYS) removals[key] = null;
    lines = editFlatSection(lines, COMPAT_SECTION_HEADER, "[model.default.compat]", removals);
    let effectiveMaxTokens = existingMaxTokens ?? 8192;
    if (effectiveMaxTokens <= 1024) {
      effectiveMaxTokens = 16000;
      lines = editFlatSection(lines, MODEL_SECTION_HEADER, "[model.default]", {
        max_tokens: String(effectiveMaxTokens),
      });
    }
    const budget = (preferred: number) => Math.min(preferred, effectiveMaxTokens - 1);
    lines.push(
      "",
      "[model.default.compat.thinking_budget_map]",
      "minimal = 1024",
      `low = ${budget(1024)}`,
      `medium = ${budget(2048)}`,
      `high = ${budget(4096)}`,
      `xhigh = ${budget(5120)}`,
      `max = ${budget(6000)}`,
      "",
    );
  } else {
    const format = inferThinkingFormat(baseUrl);
    const updates: Record<string, string | null> = {
      anthropic_thinking: null,
      thinking_format: tomlString(format),
    };
    for (const key of OPENAI_COMPAT_KEYS) {
      if (key !== "thinking_format") updates[key] = null;
    }
    lines = editFlatSection(lines, COMPAT_SECTION_HEADER, "[model.default.compat]", updates);
    if (format === "deepseek") {
      lines.push(
        "",
        "[model.default.compat.reasoning_effort_map]",
        'minimal = "high"',
        'low = "high"',
        'medium = "high"',
        'high = "high"',
        'xhigh = "max"',
        'max = "max"',
        "",
      );
    }
  }
  let result = lines.join("\n");
  if (!result.endsWith("\n")) result += "\n";
  return result;
}

function replaceModelSection(
  content: string,
  next: ParsedModelConfig,
  updateThinking: boolean,
): string {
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
  if (updateThinking) {
    updated = applyThinkingConfig(updated, next.provider, next.baseUrl, next.thinking);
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
    thinking: parsed.thinking,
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
  if (
    input.thinking !== undefined &&
    !(THINKING_LEVELS as readonly string[]).includes(input.thinking)
  ) {
    throw new ModelConfigInputError(
      `不支持的思考深度: ${String(input.thinking)}（可选 ${THINKING_LEVELS.join("、")}）`,
    );
  }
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
  const thinking = input.thinking ?? current.thinking;
  const endpointChanged =
    fields.provider !== current.provider ||
    fields.baseUrl.replace(/\/+$/, "") !== current.baseUrl.replace(/\/+$/, "");
  const updateThinking = input.thinking !== undefined || endpointChanged;
  const nextContent = replaceModelSection(
    content,
    { ...fields, apiKey, thinking },
    updateThinking,
  );
  writeFileAtomic(paths.configFile, nextContent);
  return {
    ...fields,
    thinking,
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
