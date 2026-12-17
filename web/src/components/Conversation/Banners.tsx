import type { BlockedInfo, SessionStatus } from "../../types.ts";
import { Icon } from "../Icons.tsx";

export function Banners({
  hostAvailable,
  hostMessage,
  restartingHost,
  onRestartHost,
  status,
  blockedInfo,
  onCancel,
  onResume,
}: {
  hostAvailable: boolean;
  hostMessage: string;
  restartingHost: boolean;
  onRestartHost: () => void;
  status: SessionStatus;
  blockedInfo: BlockedInfo | null;
  onCancel: () => void;
  onResume: () => void;
}) {
  const showHost = !hostAvailable;
  const showBlocked = status === "blocked" && hostAvailable;
  if (!showHost && !showBlocked) return <div className="banners" />;

  return (
    <div className="banners">
      {showHost ? (
        <div className="banner-wrapper host-banner" role="alert">
          <div className="banner-inner">
            <Icon name="alert" />
            <span className="banner-title">hibo Host 不可用</span>
            <span className="banner-message" title={hostMessage || "无法连接 hibo Host"}>
              {hostMessage || "无法连接 hibo Host"}
            </span>
            <span className="banner-spacer" />
            <button
              className="banner-action restart"
              type="button"
              title="重启 Host"
              disabled={restartingHost}
              onClick={onRestartHost}
            >
              <Icon name="refresh" />
              <span>{restartingHost ? "重启中…" : "重启 Host"}</span>
            </button>
          </div>
        </div>
      ) : null}
      {showBlocked ? (
        <div className="banner-wrapper blocked-banner" role="status">
          <div className="banner-inner">
            <Icon name="alert" />
            <span className="banner-title">Turn 已阻塞</span>
            <code className="blocked-code">{blockedInfo?.code || "blocked"}</code>
            {blockedInfo?.message ? (
              <span className="banner-message" title={blockedInfo.message}>
                {blockedInfo.message}
              </span>
            ) : null}
            <span className="banner-spacer" />
            <button
              className="banner-action"
              type="button"
              title="取消"
              aria-label="取消阻塞的 Turn"
              onClick={onCancel}
            >
              <Icon name="close" />
            </button>
            <button
              className="banner-action retry"
              type="button"
              title="重试"
              aria-label="重试阻塞的 Turn"
              onClick={onResume}
            >
              <Icon name="refresh" />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
