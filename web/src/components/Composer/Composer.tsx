import { useEffect, useRef } from "react";
import type { AttachmentDraft } from "../../types.ts";
import { formatBytes } from "../../core/format.ts";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import {
  ChevronDownIcon,
  FileIcon,
  FolderIcon,
  PlusIcon,
  SendIcon,
  ShieldIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";

export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  onAttachFiles,
  onRemoveAttachment,
  onInfo,
  running,
  blocked,
  hostAvailable,
  submitting,
  loadingSession,
  workspaceName,
  workspacePath,
  modelName,
  attachments,
  focusSignal,
}: {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  onAttachFiles: (files: File[]) => void;
  onRemoveAttachment: (localId: string) => void;
  onInfo: (text: string) => void;
  running: boolean;
  blocked: boolean;
  hostAvailable: boolean;
  submitting: boolean;
  loadingSession: boolean;
  workspaceName: string;
  workspacePath: string;
  modelName: string;
  attachments: AttachmentDraft[];
  focusSignal: number;
}) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const readyCount = attachments.filter((item) => item.status === "ready").length;
  const uploading = attachments.some((item) => item.status === "uploading");
  const hasError = attachments.some((item) => item.status === "error");
  const hasPayload = value.trim().length > 0 || readyCount > 0;
  const stops = running && !hasPayload;
  const disabledBase = blocked || !hostAvailable;
  const disabled = stops
    ? disabledBase
    : disabledBase || submitting || loadingSession || uploading || hasError || !hasPayload;
  const placeholder = blocked
    ? "已阻塞"
    : !hostAvailable
      ? "Host 不可用"
      : "发消息，或描述一个任务…";

  useEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 160)}px`;
  }, [value]);

  useEffect(() => {
    if (focusSignal > 0) textareaRef.current?.focus();
  }, [focusSignal]);

  function submitFromKeyboard() {
    if (stops || disabled) return;
    onSend();
  }

  return (
    <>
      <input
        ref={fileInputRef}
        className="hidden"
        type="file"
        multiple
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (files.length > 0) onAttachFiles(files);
        }}
      />
      <div className="mx-auto w-full max-w-[760px]">
        <InputGroup
          className={cn(
            "flex-col rounded-2xl bg-background shadow-sm transition-shadow focus-within:shadow-md",
            disabledBase && "opacity-70",
          )}
        >
          {attachments.length > 0 ? (
            <div className="flex flex-wrap gap-2 px-3 pt-3">
              {attachments.map((item) => (
                <span
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-lg border bg-muted/50 px-2 py-1 text-xs text-foreground",
                    item.status === "error" && "border-destructive/40 text-destructive",
                  )}
                  key={item.localId}
                  title={item.status === "error" ? item.error || "上传失败" : item.name}
                >
                  {item.status === "uploading" ? (
                    <Spinner className="size-3" />
                  ) : (
                    <FileIcon className="size-3.5" />
                  )}
                  <span className="max-w-[180px] truncate">{item.name}</span>
                  {item.status === "ready" ? (
                    <span className="text-muted-foreground">{formatBytes(item.size)}</span>
                  ) : null}
                  <Button
                    aria-label={`移除附件：${item.name}`}
                    className="size-4 rounded p-0 text-muted-foreground hover:text-foreground"
                    onClick={() => onRemoveAttachment(item.localId)}
                    size="icon"
                    type="button"
                    variant="ghost"
                  >
                    <XIcon className="size-3" />
                  </Button>
                </span>
              ))}
            </div>
          ) : null}
          <InputGroupTextarea
            ref={textareaRef}
            rows={1}
            className="min-h-6 max-h-[160px] px-4 pt-3.5 pb-1 text-[14px] leading-6"
            placeholder={placeholder}
            aria-label="消息输入框"
            value={value}
            disabled={disabledBase}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                submitFromKeyboard();
              }
            }}
          />
          <InputGroupAddon align="block-end" className="w-full gap-1 px-3 pb-2.5">
            <InputGroupButton
              aria-label="添加附件"
              className="size-8 rounded-full"
              disabled={disabledBase || loadingSession}
              onClick={() => fileInputRef.current?.click()}
              size="icon-sm"
              title="添加附件"
            >
              <PlusIcon className="size-4" />
            </InputGroupButton>
            <Button
              className="h-7 gap-1.5 rounded-full px-2.5 text-xs text-muted-foreground"
              onClick={() => onInfo("工具以当前系统用户权限执行，本会话为完全权限。")}
              size="sm"
              title="当前权限：完全权限（工具以当前系统用户权限执行）"
              type="button"
              variant="ghost"
            >
              <ShieldIcon className="size-3.5" />
              <span>完全权限</span>
              <ChevronDownIcon className="size-3" />
            </Button>
            <Button
              className="h-7 max-w-[180px] gap-1.5 rounded-full px-2.5 text-xs text-muted-foreground"
              onClick={() =>
                onInfo(workspacePath ? `当前工作区：${workspacePath}` : "当前工作区未设置")
              }
              size="sm"
              title={workspacePath ? `当前工作区：${workspacePath}` : "当前工作区"}
              type="button"
              variant="ghost"
            >
              <FolderIcon className="size-3.5" />
              <span className="truncate">{workspaceName}</span>
            </Button>
            <span className="flex-1" />
            <Button
              className="h-7 gap-1.5 rounded-full px-2.5 text-xs text-muted-foreground"
              onClick={() => onInfo(`当前模型：${modelName}。模型在 config.toml 中配置。`)}
              size="sm"
              title={`当前模型：${modelName}（在 config.toml 中配置）`}
              type="button"
              variant="ghost"
            >
              <span>{modelName}</span>
              <ChevronDownIcon className="size-3" />
            </Button>
            <Button
              aria-label={stops ? "停止" : "发送"}
              className="size-8 rounded-full"
              disabled={disabled}
              onClick={() => {
                if (stops) onStop();
                else if (!disabled) onSend();
              }}
              size="icon-sm"
              title={stops ? "停止" : running ? "插话（Enter）" : "发送（Enter）"}
              type="button"
              variant={stops ? "secondary" : "default"}
            >
              {stops ? <SquareIcon className="size-3.5" /> : <SendIcon className="size-3.5" />}
            </Button>
          </InputGroupAddon>
        </InputGroup>
      </div>
    </>
  );
}
