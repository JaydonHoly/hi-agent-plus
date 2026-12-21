import { useEffect, useRef, useState } from "react";
import type {
  AttachmentDraft,
  DiscoverModelsRequest,
  ModelConfigView,
  ModelOption,
  ThinkingLevel,
} from "../../types.ts";
import { formatBytes } from "../../core/format.ts";
import { THINKING_OPTIONS } from "../../core/model-presets.ts";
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
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FileIcon,
  PlusIcon,
  SendIcon,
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
  modelConfig,
  modelConfigured,
  onDiscoverModels,
  onSwitchModel,
  onSwitchThinking,
  onOpenSettings,
  running,
  blocked,
  hostAvailable,
  submitting,
  loadingSession,
  attachments,
  focusSignal,
}: {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  onAttachFiles: (files: File[]) => void;
  onRemoveAttachment: (localId: string) => void;
  modelConfig: ModelConfigView | null;
  modelConfigured: boolean;
  onDiscoverModels: (
    input: DiscoverModelsRequest,
  ) => Promise<{ ok: boolean; models: ModelOption[]; error?: string }>;
  onSwitchModel: (model: string) => Promise<{ ok: boolean; error?: string }>;
  onSwitchThinking: (thinking: ThinkingLevel) => Promise<{ ok: boolean; error?: string }>;
  onOpenSettings: () => void;
  running: boolean;
  blocked: boolean;
  hostAvailable: boolean;
  submitting: boolean;
  loadingSession: boolean;
  attachments: AttachmentDraft[];
  focusSignal: number;
}) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const modelMenuRef = useRef<HTMLDivElement | null>(null);
  const discoverSeq = useRef(0);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [menuView, setMenuView] = useState<"root" | "models" | "thinking">("root");
  const [models, setModels] = useState<ModelOption[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [switchingModel, setSwitchingModel] = useState<string | null>(null);
  const [switchingThinking, setSwitchingThinking] = useState<ThinkingLevel | null>(null);
  const [modelMenuError, setModelMenuError] = useState<string | null>(null);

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
  const modelChoices = models.map((option) => option.id);
  if (modelConfig?.model && !modelChoices.includes(modelConfig.model)) {
    modelChoices.unshift(modelConfig.model);
  }
  const modelLabel = modelConfigured && modelConfig?.model ? modelConfig.model : "配置模型";
  const thinkingLabel =
    THINKING_OPTIONS.find((option) => option.value === modelConfig?.thinking)?.label ?? "关闭";

  useEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 160)}px`;
  }, [value]);

  useEffect(() => {
    if (focusSignal > 0) textareaRef.current?.focus();
  }, [focusSignal]);

  useEffect(() => {
    if (!modelMenuOpen) return;
    function onPointerDown(event: PointerEvent) {
      if (!(event.target instanceof Element)) return;
      if (!modelMenuRef.current?.contains(event.target)) setModelMenuOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setModelMenuOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [modelMenuOpen]);

  async function loadModels() {
    if (!modelConfig) return;
    const seq = ++discoverSeq.current;
    setModelsLoading(true);
    setModelsError(null);
    setModelMenuError(null);
    const result = await onDiscoverModels({
      provider: modelConfig.provider,
      baseUrl: modelConfig.baseUrl,
    });
    if (seq !== discoverSeq.current) return;
    setModelsLoading(false);
    if (result.ok) {
      setModels(result.models);
    } else {
      setModels([]);
      setModelsError(result.error ?? "获取模型列表失败");
    }
  }

  function toggleModelMenu() {
    if (!modelConfigured || !modelConfig) {
      onOpenSettings();
      return;
    }
    const next = !modelMenuOpen;
    setModelMenuOpen(next);
    if (next) {
      setMenuView("root");
      setModelMenuError(null);
    }
  }

  function openModelsView() {
    setMenuView("models");
    setModelMenuError(null);
    void loadModels();
  }

  function openThinkingView() {
    setMenuView("thinking");
    setModelMenuError(null);
  }

  async function selectModel(id: string) {
    if (!modelConfig || switchingModel) return;
    if (id === modelConfig.model) {
      setModelMenuOpen(false);
      return;
    }
    setSwitchingModel(id);
    setModelMenuError(null);
    const result = await onSwitchModel(id);
    setSwitchingModel(null);
    if (result.ok) {
      setModelMenuOpen(false);
    } else {
      setModelMenuError(result.error ?? "切换模型失败");
    }
  }

  async function selectThinking(level: ThinkingLevel) {
    if (!modelConfig || switchingThinking !== null || switchingModel !== null) return;
    if (level === modelConfig.thinking) return;
    setSwitchingThinking(level);
    setModelMenuError(null);
    const result = await onSwitchThinking(level);
    setSwitchingThinking(null);
    if (result.ok) {
      setModelMenuOpen(false);
    } else {
      setModelMenuError(result.error ?? "切换思考深度失败");
    }
  }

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
            className="min-h-6 max-h-[160px] px-4 pt-3.5 pb-1 text-[14px] font-normal leading-6 tracking-[0.005em] placeholder:font-light placeholder:text-muted-foreground/75"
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
          <InputGroupAddon align="block-end" className="w-full gap-1 px-3 pb-2.5 font-normal">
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
            <span className="flex-1" />
            <div className="relative" ref={modelMenuRef}>
              <Button
                aria-expanded={modelMenuOpen}
                aria-haspopup="menu"
                className="h-7 max-w-[220px] gap-1.5 rounded-full px-2.5 text-xs font-light tracking-tight text-muted-foreground"
                disabled={switchingModel !== null || switchingThinking !== null}
                onClick={toggleModelMenu}
                size="sm"
                type="button"
                variant="ghost"
              >
                <span className="truncate">{modelLabel}</span>
                <ChevronDownIcon className="size-3" />
              </Button>
              {modelMenuOpen ? (
                <div
                  className="absolute right-0 bottom-full z-50 mb-2 w-60 rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg"
                  role="menu"
                >
                  {menuView === "root" ? (
                    <>
                      <button
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
                        onClick={openModelsView}
                        role="menuitem"
                        type="button"
                      >
                        <span className="shrink-0 text-muted-foreground">模型</span>
                        <span className="min-w-0 flex-1 truncate text-right text-foreground">
                          {modelLabel}
                        </span>
                        <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                      </button>
                      <button
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
                        onClick={openThinkingView}
                        role="menuitem"
                        type="button"
                      >
                        <span className="shrink-0 text-muted-foreground">思考深度</span>
                        <span className="min-w-0 flex-1 truncate text-right text-foreground">
                          {thinkingLabel}
                        </span>
                        <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                      </button>
                      <div className="my-1 h-px bg-border" />
                      <button
                        className="w-full rounded-lg px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                        onClick={() => {
                          setModelMenuOpen(false);
                          onOpenSettings();
                        }}
                        type="button"
                      >
                        模型设置…
                      </button>
                    </>
                  ) : menuView === "models" ? (
                    <>
                      <div className="flex items-center gap-1 px-1 pb-1">
                        <button
                          aria-label="返回"
                          className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                          onClick={() => {
                            setMenuView("root");
                            setModelMenuError(null);
                          }}
                          type="button"
                        >
                          <ChevronLeftIcon className="size-3.5" />
                        </button>
                        <span className="text-[11px] text-muted-foreground">选择模型</span>
                        <button
                          className="ml-auto rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
                          disabled={modelsLoading || switchingModel !== null}
                          onClick={() => void loadModels()}
                          type="button"
                        >
                          {modelsLoading ? "更新中…" : "更新"}
                        </button>
                      </div>
                      {modelMenuError ? (
                        <div className="mx-1 mb-1 rounded-md bg-destructive/10 px-2 py-1 text-[11px] text-destructive">
                          {modelMenuError}
                        </div>
                      ) : null}
                      <div className="max-h-64 overflow-y-auto">
                        {modelsLoading ? (
                          <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
                            <Spinner className="size-3" />
                            正在获取模型…
                          </div>
                        ) : modelsError ? (
                          <div className="px-2 py-2 text-xs text-destructive">
                            <div>{modelsError}</div>
                            <button
                              className="mt-1 text-muted-foreground underline-offset-2 hover:underline"
                              onClick={() => void loadModels()}
                              type="button"
                            >
                              重试
                            </button>
                          </div>
                        ) : modelChoices.length === 0 ? (
                          <div className="px-2 py-3 text-xs text-muted-foreground">暂无可用模型</div>
                        ) : (
                          modelChoices.map((id) => (
                            <button
                              aria-checked={id === modelConfig?.model}
                              className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent disabled:opacity-50"
                              disabled={switchingModel !== null}
                              key={id}
                              onClick={() => void selectModel(id)}
                              role="menuitemradio"
                              type="button"
                            >
                              <span className="min-w-0 flex-1 truncate">{id}</span>
                              {switchingModel === id ? (
                                <Spinner className="size-3" />
                              ) : id === modelConfig?.model ? (
                                <CheckIcon className="size-3.5 text-foreground" />
                              ) : null}
                            </button>
                          ))
                        )}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="flex items-center gap-1 px-1 pb-1">
                        <button
                          aria-label="返回"
                          className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                          onClick={() => {
                            setMenuView("root");
                            setModelMenuError(null);
                          }}
                          type="button"
                        >
                          <ChevronLeftIcon className="size-3.5" />
                        </button>
                        <span className="text-[11px] text-muted-foreground">思考深度</span>
                      </div>
                      {modelMenuError ? (
                        <div className="mx-1 mb-1 rounded-md bg-destructive/10 px-2 py-1 text-[11px] text-destructive">
                          {modelMenuError}
                        </div>
                      ) : null}
                      {THINKING_OPTIONS.map((option) => (
                        <button
                          aria-checked={modelConfig?.thinking === option.value}
                          className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent disabled:opacity-50"
                          disabled={switchingThinking !== null || switchingModel !== null}
                          key={option.value}
                          onClick={() => void selectThinking(option.value)}
                          role="menuitemradio"
                          type="button"
                        >
                          <span className="min-w-0 flex-1 truncate">{option.label}</span>
                          {switchingThinking === option.value ? (
                            <Spinner className="size-3" />
                          ) : modelConfig?.thinking === option.value ? (
                            <CheckIcon className="size-3.5 text-foreground" />
                          ) : null}
                        </button>
                      ))}
                    </>
                  )}
                </div>
              ) : null}
            </div>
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
