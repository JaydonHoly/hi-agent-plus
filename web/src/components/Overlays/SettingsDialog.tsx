import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import type {
  DiscoverModelsRequest,
  ModelConfigView,
  ModelOption,
  ModelProvider,
  ServiceInfo,
  UpdateModelConfigRequest,
} from "../../types.ts";
import {
  DEFAULT_MODEL_BASE_URL,
  DEFAULT_PRESET_ID,
  PROVIDER_PRESETS,
  detectPreset,
  normalizeBaseUrl,
  presetRequiresKey,
  providerLabel,
  type PresetId,
} from "../../core/model-presets.ts";
import { Icon } from "../Icons.tsx";

type SettingsSection = "model" | "system";

const SECTION_TITLES: Record<SettingsSection, string> = {
  model: "模型接入",
  system: "系统信息",
};

export function SettingsDialog({
  open,
  info,
  modelConfig,
  modelConfigLoading,
  modelConfigError,
  setupRequired,
  onLoadModelConfig,
  onSaveModelConfig,
  onDiscoverModels,
  onClose,
}: {
  open: boolean;
  info: ServiceInfo | null;
  modelConfig: ModelConfigView | null;
  modelConfigLoading: boolean;
  modelConfigError: string | null;
  setupRequired: boolean;
  onLoadModelConfig: () => Promise<void>;
  onSaveModelConfig: (
    input: UpdateModelConfigRequest,
  ) => Promise<{ ok: boolean; error?: string }>;
  onDiscoverModels: (
    input: DiscoverModelsRequest,
  ) => Promise<{ ok: boolean; models: ModelOption[]; error?: string }>;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const apiKeyRef = useRef<HTMLInputElement | null>(null);
  const discoverySeq = useRef(0);
  const [section, setSection] = useState<SettingsSection>("model");
  const [onboarding, setOnboarding] = useState(false);
  const [presetId, setPresetId] = useState<PresetId>(DEFAULT_PRESET_ID);
  const [provider, setProvider] = useState<ModelProvider>("openai-compatible");
  const [baseUrl, setBaseUrl] = useState(DEFAULT_MODEL_BASE_URL);
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [clearKey, setClearKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [modelOptions, setModelOptions] = useState<ModelOption[]>([]);
  const [connectivity, setConnectivity] = useState<"idle" | "loading" | "connected" | "error">(
    "idle",
  );
  const [connectivityError, setConnectivityError] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    };
  }, []);

  async function copyField(field: string, value: string) {
    if (!value || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedField(null), 1600);
    } catch {
      // Clipboard access can be denied by browser policy.
    }
  }

  useEffect(() => {
    if (!open) return;
    const element = dialogRef.current;
    if (element && !element.open) {
      if (typeof element.showModal === "function") element.showModal();
      else element.setAttribute("open", "");
    }
    return () => {
      if (element?.open) element.close();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setSection("model");
    setOnboarding(setupRequired);
    setNotice(null);
    setCopiedField(null);
  }, [open]);

  useEffect(() => {
    if (!open || !modelConfig) return;
    setProvider(modelConfig.provider);
    setBaseUrl(modelConfig.baseUrl);
    setPresetId(detectPreset(modelConfig.provider, modelConfig.baseUrl));
    setModel(setupRequired ? "" : modelConfig.model);
    setApiKey("");
    setShowKey(false);
    setClearKey(false);
    setModelOptions([]);
    setConnectivity("idle");
    setConnectivityError(null);
  }, [open, modelConfig, setupRequired]);

  useEffect(() => {
    if (!open || !setupRequired || !modelConfig) return;
    const timer = setTimeout(() => apiKeyRef.current?.focus(), 60);
    return () => clearTimeout(timer);
  }, [open, setupRequired, modelConfig]);

  const sameEndpoint = modelConfig
    ? modelConfig.provider === provider &&
      normalizeBaseUrl(modelConfig.baseUrl) === normalizeBaseUrl(baseUrl)
    : false;
  const keyReady =
    apiKey.trim().length > 0 || (sameEndpoint && Boolean(modelConfig?.apiKeyConfigured));
  const canDiscover = !presetRequiresKey(presetId) || keyReady;

  const runDiscovery = useCallback(
    async (
      nextProvider: ModelProvider,
      nextBaseUrl: string,
      nextApiKey: string,
      allowStored: boolean,
    ) => {
      const trimmedBaseUrl = nextBaseUrl.trim();
      if (!trimmedBaseUrl) {
        discoverySeq.current += 1;
        setModelOptions([]);
        setConnectivity("idle");
        setConnectivityError(null);
        return;
      }
      const seq = ++discoverySeq.current;
      setConnectivity("loading");
      setConnectivityError(null);
      const payload: DiscoverModelsRequest = {
        provider: nextProvider,
        baseUrl: trimmedBaseUrl,
      };
      if (nextApiKey.trim()) payload.apiKey = nextApiKey.trim();
      else if (!allowStored) payload.apiKey = "";
      const result = await onDiscoverModels(payload);
      if (seq !== discoverySeq.current) return;
      if (result.ok) {
        setModelOptions(result.models);
        setConnectivity("connected");
      } else {
        setModelOptions([]);
        setConnectivity("error");
        setConnectivityError(result.error ?? "连接失败");
      }
    },
    [onDiscoverModels],
  );

  useEffect(() => {
    if (!open || !modelConfig || section !== "model") return;
    if (!canDiscover) {
      discoverySeq.current += 1;
      setModelOptions([]);
      setConnectivity("idle");
      setConnectivityError(null);
      return;
    }
    const timer = setTimeout(() => {
      void runDiscovery(provider, baseUrl, apiKey, sameEndpoint);
    }, 450);
    return () => clearTimeout(timer);
  }, [
    open,
    modelConfig,
    section,
    provider,
    baseUrl,
    apiKey,
    sameEndpoint,
    canDiscover,
    runDiscovery,
  ]);

  if (!open) return null;

  const running = info?.host?.status === "running";
  const home = info?.home ?? "";
  const separator = home.includes("\\") ? "\\" : "/";
  const configPath = modelConfig?.configPath ?? (home ? `${home}${separator}config.toml` : "");
  const connectivityLabel =
    connectivity === "connected"
      ? "已连通"
      : connectivity === "loading"
        ? "检测中"
        : connectivity === "error"
          ? "连接失败"
          : "未检测";
  const currentPreset = modelConfig
    ? detectPreset(modelConfig.provider, modelConfig.baseUrl)
    : "custom";
  const currentProviderLabel =
    currentPreset === "custom"
      ? providerLabel(modelConfig?.provider ?? "openai-compatible")
      : (PROVIDER_PRESETS.find((preset) => preset.id === currentPreset)?.label ?? "自定义");
  const compactPath = (value: string): string => {
    if (!value) return "—";
    const parts = value.split(/[\\/]+/).filter(Boolean);
    return parts.length <= 2 ? value : `…${separator}${parts.slice(-2).join(separator)}`;
  };
  const pathRows = [
    { field: "home", label: "数据目录", value: home },
    { field: "config", label: "配置文件", value: configPath },
  ];
  const showSetupNote = setupRequired && presetRequiresKey(presetId) && !apiKey.trim();
  const modelChoices = modelOptions.map((option) => option.id);
  if (model && !modelChoices.includes(model)) modelChoices.unshift(model);
  const canSelectModel = connectivity === "connected" && modelOptions.length > 0;
  const isDirty = modelConfig
    ? provider !== modelConfig.provider ||
      normalizeBaseUrl(baseUrl) !== normalizeBaseUrl(modelConfig.baseUrl) ||
      model !== modelConfig.model ||
      apiKey.trim().length > 0 ||
      clearKey
    : true;
  const canSave =
    !saving &&
    !modelConfigLoading &&
    Boolean(modelConfig) &&
    model.trim().length > 0 &&
    (isDirty || notice?.kind === "error");

  function selectPreset(nextId: PresetId) {
    const preset = PROVIDER_PRESETS.find((item) => item.id === nextId);
    if (!preset) return;
    const savedMatches =
      !setupRequired &&
      modelConfig !== null &&
      detectPreset(modelConfig.provider, modelConfig.baseUrl) === nextId;
    setPresetId(nextId);
    setNotice(null);
    setClearKey(false);
    setApiKey("");
    setModelOptions([]);
    setConnectivity("idle");
    setConnectivityError(null);
    if (nextId !== "custom") {
      setProvider(preset.provider);
      setBaseUrl(preset.baseUrl);
    }
    setModel(savedMatches ? (modelConfig?.model ?? "") : "");
  }

  function closeOnBackdrop(event: MouseEvent<HTMLDialogElement>) {
    if (event.target === event.currentTarget) onClose();
  }

  async function saveModelConfig() {
    if (!modelConfig) return;
    setNotice(null);
    const trimmedUrl = baseUrl.trim();
    const trimmedModel = model.trim();
    if (!trimmedUrl) {
      setNotice({ kind: "error", text: "请填写服务地址" });
      return;
    }
    if (!trimmedModel) {
      setNotice({ kind: "error", text: "请选择模型" });
      return;
    }
    const payload: UpdateModelConfigRequest = {
      provider,
      baseUrl: trimmedUrl,
      model: trimmedModel,
    };
    if (apiKey.trim()) payload.apiKey = apiKey.trim();
    else if (clearKey || !sameEndpoint) payload.clearApiKey = true;
    setSaving(true);
    const result = await onSaveModelConfig(payload);
    setSaving(false);
    if (result.ok) {
      setApiKey("");
      setShowKey(false);
      setClearKey(false);
      setNotice({ kind: "success", text: "已保存并应用" });
      if (onboarding) {
        if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = window.setTimeout(() => {
          closeTimerRef.current = null;
          onClose();
        }, 600);
      }
    } else {
      setNotice({ kind: "error", text: result.error ?? "保存失败" });
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className={`dialog settings-dialog${onboarding ? " onboarding" : ""}`}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={closeOnBackdrop}
    >
      <div className="dialog-form">
        <div className="settings-shell">
          {!onboarding ? (
            <aside className="settings-nav">
              <div className="settings-nav-title">设置</div>
              <nav className="settings-nav-list" aria-label="设置分类">
                <button
                  className={`settings-nav-item${section === "model" ? " active" : ""}`}
                  type="button"
                  aria-current={section === "model" ? "page" : undefined}
                  onClick={() => setSection("model")}
                >
                  <Icon name="server" />
                  <span>模型接入</span>
                </button>
                <button
                  className={`settings-nav-item${section === "system" ? " active" : ""}`}
                  type="button"
                  aria-current={section === "system" ? "page" : undefined}
                  onClick={() => setSection("system")}
                >
                  <Icon name="cpu" />
                  <span>系统信息</span>
                </button>
              </nav>
            </aside>
          ) : null}

          <section className="settings-content">
            <header className="settings-content-head">
              <h3>{onboarding ? "配置模型" : SECTION_TITLES[section]}</h3>
              <button
                className="settings-close"
                type="button"
                aria-label="关闭设置"
                onClick={onClose}
              >
                <Icon name="close" />
              </button>
            </header>

            {section === "model" ? (
              <>
                <div className="settings-content-body">
                  {modelConfigError ? (
                    <div className="settings-error-card" role="alert">
                      <span>{modelConfigError}</span>
                      <button
                        className="settings-link-btn"
                        type="button"
                        onClick={() => void onLoadModelConfig()}
                      >
                        重试
                      </button>
                    </div>
                  ) : null}

                  {!modelConfig && modelConfigLoading ? (
                    <div className="settings-loading">
                      <span className="spinner-dot" />
                      <span>正在读取模型配置…</span>
                    </div>
                  ) : null}

                  {!modelConfig && !modelConfigLoading && !modelConfigError ? (
                    <div className="settings-loading">
                      <span>未读取到模型配置</span>
                    </div>
                  ) : null}

                  {modelConfig ? (
                    <>
                      {showSetupNote ? (
                        <div className="model-setup-note" role="status">
                          <span className="status-dot blocked" />
                          <span>请输入 API Key 启用模型</span>
                        </div>
                      ) : null}
                      {!onboarding ? (
                        <div className="model-status-card">
                          <span className="model-status-icon">
                            <Icon name="server" size={18} />
                          </span>
                          <div className="model-status-main">
                            <div className="model-status-line">
                              <span className="model-status-model">{modelConfig.model}</span>
                              <span className="provider-chip">{currentProviderLabel}</span>
                            </div>
                          </div>
                          <span className={`host-pill${running ? " running" : " unavailable"}`}>
                            <span className={`status-dot${running ? " completed" : ""}`} />
                            {running ? "Host 运行中" : "Host 不可用"}
                          </span>
                        </div>
                      ) : null}

                      <div className="form-field">
                        <span className="form-label">服务商</span>
                        <div className="select-field">
                          <select
                            className="field-input field-select"
                            value={presetId}
                            disabled={saving}
                            onChange={(event) => selectPreset(event.target.value as PresetId)}
                          >
                            {PROVIDER_PRESETS.map((preset) => (
                              <option key={preset.id} value={preset.id}>
                                {preset.label}
                              </option>
                            ))}
                          </select>
                          <Icon name="chevronDown" />
                        </div>
                      </div>

                      {presetId === "custom" ? (
                        <div className="form-row">
                          <div className="form-field grow-1">
                            <span className="form-label">协议</span>
                            <div className="select-field">
                              <select
                                className="field-input field-select"
                                value={provider}
                                disabled={saving}
                                onChange={(event) => {
                                  setProvider(event.target.value as ModelProvider);
                                  setNotice(null);
                                }}
                              >
                                <option value="openai-compatible">OpenAI 兼容</option>
                                <option value="anthropic">Anthropic</option>
                              </select>
                              <Icon name="chevronDown" />
                            </div>
                          </div>
                          <label className="form-field grow-2">
                            <span className="form-label">服务地址</span>
                            <input
                              className="field-input mono"
                              type="url"
                              value={baseUrl}
                              placeholder={
                                provider === "anthropic"
                                  ? "https://api.anthropic.com"
                                  : "https://example.com/v1"
                              }
                              spellCheck={false}
                              disabled={saving}
                              onChange={(event) => {
                                setBaseUrl(event.target.value);
                                setNotice(null);
                              }}
                            />
                          </label>
                        </div>
                      ) : null}

                      <div className="form-field">
                        <div className="form-label-row">
                          <label className="form-label" htmlFor="settings-api-key">
                            API Key
                          </label>
                          {sameEndpoint && modelConfig.apiKeyConfigured && !apiKey.trim() && !saving ? (
                            <button
                              className="settings-link-btn"
                              type="button"
                              onClick={() => {
                                setClearKey((value) => !value);
                                setNotice(null);
                              }}
                            >
                              {clearKey ? "保留密钥" : "清除密钥"}
                            </button>
                          ) : null}
                        </div>
                        <div className="secret-field">
                          <input
                            ref={apiKeyRef}
                            id="settings-api-key"
                            className="field-input mono"
                            type={showKey ? "text" : "password"}
                            value={apiKey}
                            autoComplete="new-password"
                            spellCheck={false}
                            disabled={saving}
                            placeholder={
                              sameEndpoint && modelConfig.apiKeyConfigured
                                ? clearKey
                                  ? "保存后清除已保存密钥"
                                  : "已保存，留空不修改"
                                : "输入 API Key"
                            }
                            onChange={(event) => {
                              setApiKey(event.target.value);
                              if (event.target.value.trim()) setClearKey(false);
                              setNotice(null);
                            }}
                          />
                          <button
                            className="secret-toggle"
                            type="button"
                            aria-label={showKey ? "隐藏密钥" : "显示密钥"}
                            disabled={saving}
                            onClick={() => setShowKey((value) => !value)}
                          >
                            <Icon name={showKey ? "eyeOff" : "eye"} />
                          </button>
                        </div>
                      </div>

                      <div className="form-field">
                        <div className="form-label-row">
                          <label className="form-label" htmlFor="settings-model">
                            模型
                          </label>
                          <span className={`model-connectivity ${connectivity}`}>
                            <span className="status-dot" />
                            {connectivityLabel}
                          </span>
                        </div>
                        <div className="model-picker">
                          <div className="select-field">
                            <select
                              id="settings-model"
                              className="field-input field-select"
                              value={model}
                              disabled={saving || !canSelectModel}
                              onChange={(event) => {
                                setModel(event.target.value);
                                setNotice(null);
                              }}
                            >
                              <option value="" disabled>
                                {connectivity === "loading"
                                  ? "更新中…"
                                  : canSelectModel
                                    ? "选择模型"
                                    : "请先更新模型"}
                              </option>
                              {modelChoices.map((id) => (
                                <option key={id} value={id}>
                                  {id}
                                </option>
                              ))}
                            </select>
                            <Icon name="chevronDown" />
                          </div>
                          <button
                            className={`update-models-btn${connectivity === "loading" ? " loading" : ""}`}
                            type="button"
                            aria-label="更新模型列表"
                            disabled={
                              saving ||
                              connectivity === "loading" ||
                              !baseUrl.trim() ||
                              !canDiscover
                            }
                            onClick={() =>
                              void runDiscovery(provider, baseUrl, apiKey, sameEndpoint)
                            }
                          >
                            <Icon name="refresh" />
                            <span>更新</span>
                          </button>
                        </div>
                        {connectivity === "error" && connectivityError ? (
                          <p className="form-error">{connectivityError}</p>
                        ) : null}
                      </div>
                    </>
                  ) : null}
                </div>

                <footer className="settings-footer">
                  <div className="settings-footer-status">
                    {notice ? (
                      <span className={`settings-notice ${notice.kind}`} role="status">
                        {notice.kind === "success" ? <Icon name="check" size={14} /> : null}
                        {notice.text}
                      </span>
                    ) : null}
                  </div>
                  <div className="settings-footer-actions">
                    <button className="dialog-btn" type="button" onClick={onClose} disabled={saving}>
                      关闭
                    </button>
                    <button
                      className="dialog-btn primary"
                      type="button"
                      disabled={!canSave}
                      onClick={() => void saveModelConfig()}
                    >
                      {saving
                        ? "保存中…"
                        : !isDirty && notice?.kind === "success"
                          ? "已保存"
                          : "保存并应用"}
                    </button>
                  </div>
                </footer>
              </>
            ) : (
              <>
                <div className="settings-content-body system-info">
                  <div className="system-panel">
                    <section className="system-group">
                      <div className="system-card-title">运行</div>
                      <dl className="system-rows">
                        <div className="system-row">
                          <dt>Host</dt>
                          <dd>
                            <span className={`host-pill${running ? " running" : " unavailable"}`}>
                              <span className={`status-dot${running ? " completed" : ""}`} />
                              {running ? "运行中" : "不可用"}
                            </span>
                            {!running && info?.host?.status === "unavailable" ? (
                              <span className="system-host-error">{info.host.message}</span>
                            ) : null}
                          </dd>
                        </div>
                        <div className="system-row">
                          <dt>版本</dt>
                          <dd>{info?.version ?? "—"}</dd>
                        </div>
                      </dl>
                    </section>

                    <section className="system-group">
                      <div className="system-card-title">本机数据</div>
                      <dl className="system-rows">
                        {pathRows.map((row) => (
                          <div className="system-row" key={row.field}>
                            <dt>{row.label}</dt>
                            <dd>
                              <code className="system-value-path">{compactPath(row.value)}</code>
                              <button
                                aria-label={
                                  copiedField === row.field
                                    ? `已复制${row.label}`
                                    : `复制${row.label}`
                                }
                                className={`system-copy-btn${copiedField === row.field ? " copied" : ""}`}
                                disabled={!row.value}
                                onClick={() => void copyField(row.field, row.value)}
                                type="button"
                              >
                                <Icon name={copiedField === row.field ? "check" : "copy"} size={14} />
                              </button>
                            </dd>
                          </div>
                        ))}
                      </dl>
                    </section>
                  </div>
                </div>
                <footer className="settings-footer">
                  <div className="settings-footer-status" />
                  <div className="settings-footer-actions">
                    <button className="dialog-btn primary" type="button" onClick={onClose}>
                      关闭
                    </button>
                  </div>
                </footer>
              </>
            )}
          </section>
        </div>
      </div>
    </dialog>
  );
}
