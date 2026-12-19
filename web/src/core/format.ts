const CONTEXT_PREFIX = /^\[当前工作目录：[^\]]*\]\r?\n/;

export function stripWorkingDirectoryPrefix(text: string): string {
  return text.replace(CONTEXT_PREFIX, "");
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

export function workspaceDisplayLabel(name: string, path: string): string {
  const trimmed = name.trim();
  if (trimmed) return trimmed;
  return basename(path) || path;
}

export function sessionAgeText(createdAt: string, now = Date.now()): string {
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created)) return "";
  const diff = Math.max(0, now - created);
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}小时前`;
  return `${Math.floor(diff / 86_400_000)}天前`;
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

export type AttachmentKind = "image" | "doc" | "sheet" | "archive" | "code" | "file";

export interface AttachmentView {
  name: string;
  artifact: string | null;
  kind: AttachmentKind;
}

export function attachmentIconName(kind: AttachmentKind): "image" | "doc" | "sheet" | "fileArchive" | "code" | "file" {
  switch (kind) {
    case "image":
      return "image";
    case "doc":
      return "doc";
    case "sheet":
      return "sheet";
    case "archive":
      return "fileArchive";
    case "code":
      return "code";
    default:
      return "file";
  }
}

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico"]);
const SHEET_EXTENSIONS = new Set(["xls", "xlsx", "csv", "ods", "numbers"]);
const ARCHIVE_EXTENSIONS = new Set(["zip", "rar", "7z", "tar", "gz", "bz2", "xz"]);
const CODE_EXTENSIONS = new Set([
  "js", "jsx", "ts", "tsx", "json", "html", "htm", "css", "scss", "less", "vue", "svelte",
  "py", "rb", "go", "rs", "java", "kt", "c", "h", "cpp", "hpp", "cs", "php", "sh", "ps1",
  "bat", "sql", "yaml", "yml", "toml", "xml",
]);
const DOC_EXTENSIONS = new Set(["pdf", "doc", "docx", "txt", "md", "markdown", "rtf", "log", "odt"]);

function extensionOf(value: string): string {
  const base = value.split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

export function attachmentView(item: unknown): AttachmentView | null {
  let name: string | null = null;
  let artifact: string | null = null;
  let mediaType = "";
  let kindHint = "";
  if (typeof item === "string") {
    name = item.trim() || null;
  } else if (item && typeof item === "object") {
    const record = item as Record<string, unknown>;
    if (typeof record.name === "string" && record.name.trim()) name = record.name.trim();
    if (typeof record.artifact === "string" && record.artifact.trim()) artifact = record.artifact.trim();
    if (typeof record.media_type === "string") mediaType = record.media_type.toLowerCase();
    for (const key of ["kind", "type"]) {
      if (typeof record[key] === "string" && record[key]) {
        kindHint = String(record[key]).toLowerCase();
        break;
      }
    }
  }
  if (!name) {
    if (!artifact) return null;
    const base = artifact.split(/[\\/]/).pop() ?? artifact;
    name = base.replace(/^[0-9a-f]{8,}\./i, "附件.");
  }
  const ext = extensionOf(name) || (artifact ? extensionOf(artifact) : "");
  let kind: AttachmentKind = "file";
  if (
    kindHint === "image" ||
    mediaType.startsWith("image/") ||
    IMAGE_EXTENSIONS.has(ext)
  ) {
    kind = "image";
  } else if (CODE_EXTENSIONS.has(ext)) {
    kind = "code";
  } else if (SHEET_EXTENSIONS.has(ext)) {
    kind = "sheet";
  } else if (ARCHIVE_EXTENSIONS.has(ext)) {
    kind = "archive";
  } else if (DOC_EXTENSIONS.has(ext)) {
    kind = "doc";
  }
  return { name, artifact, kind };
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
