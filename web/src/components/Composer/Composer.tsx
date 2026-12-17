import { useEffect, useRef } from "react";
import type { AttachmentDraft } from "../../types.ts";
import { formatBytes } from "../../core/format.ts";
import { Icon } from "../Icons.tsx";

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
    element.style.height = `${Math.min(element.scrollHeight, 140)}px`;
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
        className="composer-file-input"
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
      <div className={`composer${disabledBase ? " disabled" : ""}`} id="composer">
        <textarea
          ref={textareaRef}
          className="composer-input"
          rows={1}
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
        {attachments.length > 0 ? (
          <div className="composer-attachments">
            {attachments.map((item) => (
              <span
                key={item.localId}
                className={`attachment-chip${item.status === "error" ? " error" : ""}${item.status === "uploading" ? " uploading" : ""}`}
                title={item.status === "error" ? item.error || "上传失败" : item.name}
              >
                {item.status === "uploading" ? (
                  <span className="spinner-dot" />
                ) : (
                  <Icon name={item.status === "error" ? "alert" : "file"} />
                )}
                <span className="attachment-name">{item.name}</span>
                {item.status === "ready" ? (
                  <span className="attachment-size">{formatBytes(item.size)}</span>
                ) : null}
                <button
                  className="attachment-remove"
                  type="button"
                  title="移除附件"
                  aria-label={`移除附件：${item.name}`}
                  onClick={() => onRemoveAttachment(item.localId)}
                >
                  <Icon name="close" size={12} />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        <div className="composer-bar">
          <button
            className="composer-tool circle-add"
            type="button"
            title="添加附件"
            aria-label="添加附件"
            disabled={disabledBase || loadingSession}
            onClick={() => fileInputRef.current?.click()}
          >
            <Icon name="plus" size={14} />
          </button>
          <button
            className="ctrl-chip"
            type="button"
            title="当前权限：完全权限（工具以当前系统用户权限执行）"
            onClick={() => onInfo("工具以当前系统用户权限执行，本会话为完全权限。")}
          >
            <Icon name="shield" />
            <span>完全权限</span>
            <Icon name="chevronDown" className="chev" size={14} />
          </button>
          <button
            className="ctrl-chip"
            type="button"
            title={workspacePath ? `当前工作区：${workspacePath}` : "当前工作区"}
            onClick={() =>
              onInfo(workspacePath ? `当前工作区：${workspacePath}` : "当前工作区未设置")
            }
          >
            <Icon name="folder" />
            <span className="workspace-label">{workspaceName}</span>
          </button>
          <span className="composer-spacer" />
          <button
            className="model-chip"
            type="button"
            title={`当前模型：${modelName}（在 config.toml 中配置）`}
            onClick={() => onInfo(`当前模型：${modelName}。模型在 config.toml 中配置。`)}
          >
            <span>{modelName}</span>
            <Icon name="chevronDown" size={14} />
          </button>
          <button
            className="send-circle"
            type="button"
            title={stops ? "停止" : running ? "插话（Enter）" : "发送（Enter）"}
            aria-label={stops ? "停止" : "发送"}
            disabled={disabled}
            onClick={() => {
              if (stops) onStop();
              else if (!disabled) onSend();
            }}
          >
            <Icon name={stops ? "stop" : "send"} />
          </button>
        </div>
      </div>
    </>
  );
}
