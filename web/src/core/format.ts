const CONTEXT_PREFIX = /^\[当前工作目录：[^\]]*\]\r?\n/;

export function stripWorkingDirectoryPrefix(text: string): string {
  return text.replace(CONTEXT_PREFIX, "");
}

export function isAbsolutePath(value: string): boolean {
  return /^([A-Za-z]:[\\/]|\\\\|\/)/.test(value.trim());
}

export function normalizePath(value: string): string {
  const trimmed = value.trim();
  if (/^[A-Za-z]:[\\/]?$/.test(trimmed)) return `${trimmed.slice(0, 2).toUpperCase()}\\`;
  if (/^[\\/]+$/.test(trimmed)) return trimmed[0] ?? "";
  return trimmed.replace(/[\\/]+$/, "");
}

export function pathKey(value: string): string {
  const normalized = normalizePath(value);
  const windowsStyle = /^[A-Za-z]:/.test(normalized) || normalized.includes("\\");
  return windowsStyle ? normalized.replaceAll("/", "\\").toLowerCase() : normalized;
}

export function basename(value: string): string {
  const normalized = normalizePath(value);
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? normalized;
}

export function workspaceLabel(path: string, defaultWorkspace: string): string {
  if (pathKey(path) === pathKey(defaultWorkspace)) return "默认目录";
  return basename(path);
}

export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size < 0) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function autoTitle(
  text: string,
  attachments: Array<{ name?: string }> = [],
): string {
  const cleaned = stripWorkingDirectoryPrefix(text ?? "").replace(/\s+/g, " ").trim();
  let source = cleaned;
  if (!source) {
    const first = attachments.find(
      (item) => typeof item?.name === "string" && item.name.trim().length > 0,
    );
    if (first?.name) source = first.name.trim();
  }
  if (!source) return "新会话";
  const chars = Array.from(source);
  const max = 24;
  if (chars.length <= max) return source;
  return `${chars.slice(0, max).join("")}…`;
}

export function attachmentLabel(item: unknown): string | null {
  if (typeof item === "string") return item.trim() || null;
  if (!item || typeof item !== "object") return null;
  const record = item as Record<string, unknown>;
  if (typeof record.name === "string" && record.name.trim()) return record.name;
  if (typeof record.attachment_id === "string" && record.attachment_id) {
    return record.attachment_id;
  }
  if (record.type === "image") {
    return typeof record.media_type === "string" ? `图片（${record.media_type}）` : "图片";
  }
  if (record.type === "audio") {
    return typeof record.media_type === "string" ? `音频（${record.media_type}）` : "音频";
  }
  if (record.type === "file") {
    return typeof record.media_type === "string" ? `文件（${record.media_type}）` : "文件";
  }
  if (typeof record.type === "string" && record.type) return `附件（${record.type}）`;
  return null;
}

export function errorText(error: unknown): string {
  if (!error) return "未知错误";
  if (typeof error === "string") return error;
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message) return message;
  }
  return String(error);
}
