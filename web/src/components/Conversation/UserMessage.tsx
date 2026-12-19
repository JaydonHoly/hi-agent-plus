import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Message, MessageContent } from "@/components/ai-elements/message";
import { cn } from "@/lib/utils";
import {
  FileArchiveIcon,
  FileCode2Icon,
  FileIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  ImageIcon,
  XIcon,
} from "lucide-react";
import { attachmentView, type AttachmentKind, type AttachmentView } from "../../core/format.ts";
import type { UserEntry } from "../../core/transcript.ts";
import { Markdown } from "./Markdown.tsx";

const COLLAPSED_HEIGHT = 72;

function trimEdgeNewlines(text: string): string {
  return text.replace(/^(?:\r?\n)+/, "").replace(/(?:\r?\n)+$/, "");
}

function countVisualLines(element: HTMLElement): number {
  const tops: number[] = [];
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    if (node.textContent && node.textContent.trim()) {
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (rect.width > 0 && rect.height > 0) tops.push(rect.top);
      }
    }
    node = walker.nextNode();
  }
  tops.sort((left, right) => left - right);
  let lines = 0;
  let lastTop = Number.NEGATIVE_INFINITY;
  for (const top of tops) {
    if (top - lastTop > 4) {
      lines += 1;
      lastTop = top;
    }
  }
  return lines;
}

function attachmentGlyph(kind: AttachmentKind) {
  switch (kind) {
    case "image":
      return ImageIcon;
    case "doc":
      return FileTextIcon;
    case "sheet":
      return FileSpreadsheetIcon;
    case "archive":
      return FileArchiveIcon;
    case "code":
      return FileCode2Icon;
    default:
      return FileIcon;
  }
}

function ImageLightbox({
  src,
  name,
  onClose,
}: {
  src: string;
  name: string;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return createPortal(
    <div
      className="fixed inset-0 z-[120] flex cursor-zoom-out items-center justify-center bg-black/75 p-8"
      role="dialog"
      aria-modal="true"
      aria-label={name}
      onClick={onClose}
    >
      <button
        className="absolute top-4 right-4 grid size-8 place-items-center rounded-full bg-white/15 text-white transition-colors hover:bg-white/25"
        type="button"
        aria-label="关闭图片预览"
        onClick={onClose}
      >
        <XIcon className="size-4" />
      </button>
      <img
        className="max-h-[86vh] max-w-[92vw] cursor-default rounded-lg object-contain shadow-2xl"
        src={src}
        alt={name}
        onClick={(event) => event.stopPropagation()}
      />
    </div>,
    document.body,
  );
}

function UserAttachmentCard({
  view,
  loadAttachment,
  onOpenImage,
  onOpenFile,
}: {
  view: AttachmentView;
  loadAttachment: (artifact: string) => Promise<Blob>;
  onOpenImage: (url: string, name: string) => void;
  onOpenFile: (artifact: string) => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const isImage = view.kind === "image" && view.artifact !== null;

  useEffect(() => {
    setUrl(null);
    setFailed(false);
    if (!isImage || !view.artifact) return;
    let cancelled = false;
    let objectUrl: string | null = null;
    void loadAttachment(view.artifact)
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [isImage, view.artifact, loadAttachment]);

  const showImage = isImage && !failed;
  const canOpen = view.artifact !== null && (!showImage || url !== null);
  const Glyph = attachmentGlyph(view.kind);

  return (
    <button
      className={cn(
        "group relative overflow-hidden border bg-background transition-all",
        showImage
          ? "size-20 rounded-lg hover:shadow-md"
          : "grid size-11 place-items-center rounded-lg bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground",
        !canOpen && "cursor-default opacity-60",
      )}
      type="button"
      disabled={!canOpen}
      aria-label={showImage ? `查看图片：${view.name}` : `打开附件：${view.name}`}
      onClick={() => {
        if (!view.artifact) return;
        if (showImage) {
          if (url) onOpenImage(url, view.name);
        } else {
          onOpenFile(view.artifact);
        }
      }}
    >
      {showImage ? (
        url ? (
          <img
            className="size-full object-cover"
            src={url}
            alt={view.name}
            onError={() => setFailed(true)}
          />
        ) : (
          <span className="block size-full animate-pulse bg-muted" />
        )
      ) : (
        <Glyph className="size-5" />
      )}
    </button>
  );
}

export function UserMessage({
  entry,
  onOpenAttachment,
  loadAttachment,
}: {
  entry: UserEntry;
  onOpenAttachment: (artifact: string) => void;
  loadAttachment: (artifact: string) => Promise<Blob>;
}) {
  const text = trimEdgeNewlines(entry.text);
  const attachments = entry.attachments
    .map((item) => attachmentView(item))
    .filter((item): item is AttachmentView => item !== null);
  const [expanded, setExpanded] = useState(false);
  const [lightbox, setLightbox] = useState<{ src: string; name: string } | null>(null);
  const [layout, setLayout] = useState({ collapsible: false, height: 0 });
  const contentRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const element = contentRef.current;
    if (!element) return;
    const measure = () => {
      const height = element.scrollHeight;
      const collapsible = countVisualLines(element) > 3;
      setLayout((previous) =>
        previous.height === height && previous.collapsible === collapsible
          ? previous
          : { height, collapsible },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text]);

  useEffect(() => {
    setExpanded(false);
  }, [entry.messageId]);

  if (!text && attachments.length === 0) return null;

  const collapsed = layout.collapsible && !expanded;

  return (
    <Message className="gap-2" from="user">
      {attachments.length > 0 ? (
        <div className="flex max-w-full flex-wrap justify-end gap-2">
          {attachments.map((view, index) => (
            <UserAttachmentCard
              key={`${index}-${view.name}`}
              view={view}
              loadAttachment={loadAttachment}
              onOpenImage={(src, name) => setLightbox({ src, name })}
              onOpenFile={onOpenAttachment}
            />
          ))}
        </div>
      ) : null}
      {text ? (
        <MessageContent
          className={cn("gap-0 text-[14px] leading-6", layout.collapsible && "w-full")}
        >
          <div
            className={cn(
              "overflow-hidden transition-[max-height] duration-300 ease-out",
              collapsed && "[mask-image:linear-gradient(to_bottom,#000_68%,rgba(0,0,0,0.28))]",
            )}
            style={
              layout.collapsible
                ? { maxHeight: expanded ? `${layout.height}px` : `${COLLAPSED_HEIGHT}px` }
                : undefined
            }
          >
            <div ref={contentRef} className="[&_p]:my-0 [&_p+p]:mt-1.5">
              <Markdown text={text} />
            </div>
          </div>
          {collapsed ? (
            <button
              className="mt-1 h-6 w-fit p-0 text-left text-xs leading-6 text-muted-foreground hover:text-foreground"
              type="button"
              onClick={() => setExpanded(true)}
            >
              展开全部
            </button>
          ) : null}
          {layout.collapsible && expanded ? (
            <button
              className="mt-1 h-6 w-fit p-0 text-left text-xs leading-6 text-muted-foreground hover:text-foreground"
              type="button"
              onClick={() => setExpanded(false)}
            >
              折叠
            </button>
          ) : null}
        </MessageContent>
      ) : null}
      {lightbox ? (
        <ImageLightbox
          src={lightbox.src}
          name={lightbox.name}
          onClose={() => setLightbox(null)}
        />
      ) : null}
    </Message>
  );
}
