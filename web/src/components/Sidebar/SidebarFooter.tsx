import type { ConnectionStatus } from "../../types.ts";
import { Icon } from "../Icons.tsx";

export function SidebarFooter({
  connectionStatus,
  onOpenSettings,
}: {
  connectionStatus: ConnectionStatus;
  onOpenSettings: () => void;
}) {
  return (
    <div className="side-foot">
      {connectionStatus !== "connected" ? (
        <span
          className={`conn-status ${connectionStatus}`}
          role="status"
          title={connectionStatus === "disconnected" ? "连接已断开" : "已重新连接"}
        >
          <span className="status-dot" />
          <span>{connectionStatus === "disconnected" ? "连接已断开" : "已重新连接"}</span>
        </span>
      ) : null}
      <button
        className="settings-entry"
        type="button"
        title="设置"
        aria-label="设置"
        onClick={onOpenSettings}
      >
        <Icon name="settings" />
        <span>设置</span>
      </button>
    </div>
  );
}
