import type { ModelConfigView, ModelProvider, ThinkingLevel } from "../types.ts";

export const THINKING_OPTIONS: Array<{ value: ThinkingLevel; label: string }> = [
  { value: "off", label: "关闭" },
  { value: "minimal", label: "极低" },
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "xhigh", label: "超高" },
  { value: "max", label: "最高" },
];

export type PresetId =
  | "deepseek"
  | "openai"
  | "anthropic"
  | "moonshot"
  | "siliconflow"
  | "openrouter"
  | "ollama"
  | "custom";

export interface ProviderPreset {
  id: PresetId;
  label: string;
  provider: ModelProvider;
  baseUrl: string;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: "deepseek",
    label: "DeepSeek",
    provider: "openai-compatible",
    baseUrl: "https://api.deepseek.com/v1",
  },
  {
    id: "openai",
    label: "OpenAI",
    provider: "openai-compatible",
    baseUrl: "https://api.openai.com/v1",
  },
  {
    id: "anthropic",
    label: "Anthropic",
    provider: "anthropic",
    baseUrl: "https://api.anthropic.com",
  },
  {
    id: "moonshot",
    label: "Kimi",
    provider: "openai-compatible",
    baseUrl: "https://api.moonshot.cn/v1",
  },
  {
    id: "siliconflow",
    label: "SiliconFlow",
    provider: "openai-compatible",
    baseUrl: "https://api.siliconflow.cn/v1",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    provider: "openai-compatible",
    baseUrl: "https://openrouter.ai/api/v1",
  },
  {
    id: "ollama",
    label: "Ollama（本地）",
    provider: "openai-compatible",
    baseUrl: "http://127.0.0.1:11434/v1",
  },
  { id: "custom", label: "自定义", provider: "openai-compatible", baseUrl: "" },
];

export const DEFAULT_PRESET_ID: PresetId = "deepseek";
export const DEFAULT_MODEL_BASE_URL = "https://api.deepseek.com/v1";

export function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

export function detectPreset(provider: ModelProvider, baseUrl: string): PresetId {
  const normalized = normalizeBaseUrl(baseUrl);
  return (
    PROVIDER_PRESETS.find(
      (preset) =>
        preset.id !== "custom" &&
        preset.provider === provider &&
        normalizeBaseUrl(preset.baseUrl) === normalized,
    )?.id ?? "custom"
  );
}

export function providerLabel(provider: ModelProvider): string {
  return provider === "anthropic" ? "Anthropic" : "OpenAI 兼容";
}

export function presetRequiresKey(id: PresetId): boolean {
  return id !== "ollama" && id !== "custom";
}

export function needsModelSetup(config: ModelConfigView | null): boolean {
  if (!config) return true;
  if (!config.model.trim()) return true;
  if (config.apiKeyConfigured) return false;
  return presetRequiresKey(detectPreset(config.provider, config.baseUrl));
}
