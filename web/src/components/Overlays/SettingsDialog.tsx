import { useEffect, useRef, type MouseEvent } from "react";
import type { ServiceInfo } from "../../types.ts";

export function SettingsDialog({
  open,
  info,
  onClose,
}: {
  open: boolean;
  info: ServiceInfo | null;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);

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

  if (!open) return null;

  const running = info?.host?.status === "running";
  const model = running && typeof info?.host?.model === "string" ? info.host.model : "default";
  const home = info?.home ?? "";
  const separator = home.includes("\\") ? "\\" : "/";
  const configPath = home ? `${home}${separator}config.toml` : "";

  function closeOnBackdrop(event: MouseEvent<HTMLDialogElement>) {
    if (event.target === event.currentTarget) onClose();
  }

  return (
    <dialog
      ref={dialogRef}
      className="dialog"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={closeOnBackdrop}
    >
      <div className="dialog-form">
        <div className="dialog-head">
          <h2>设置</h2>
        </div>
        <div className="dialog-body">
          <dl className="settings-list">
            <div>
              <dt>当前模型</dt>
              <dd>{model}</dd>
            </div>
            <div>
              <dt>Host 状态</dt>
              <dd>{running ? "运行中" : info?.host?.message || "不可用"}</dd>
            </div>
            <div>
              <dt>配置文件</dt>
              <dd>
                <code>{configPath || "—"}</code>
              </dd>
            </div>
            <div>
              <dt>数据目录</dt>
              <dd>
                <code>{home || "—"}</code>
              </dd>
            </div>
            <div>
              <dt>默认工作区</dt>
              <dd>
                <code>{info?.defaultWorkspace || "—"}</code>
              </dd>
            </div>
            <div>
              <dt>版本</dt>
              <dd>{info?.version ?? "—"}</dd>
            </div>
          </dl>
          <p className="dialog-hint">模型与技能在 config.toml 和 skills/ 中配置，修改后运行 hips restart 生效。</p>
        </div>
        <div className="dialog-foot">
          <button className="dialog-btn primary" type="button" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </dialog>
  );
}
