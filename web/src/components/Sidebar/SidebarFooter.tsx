import type { ServiceInfo } from "../../types.ts";
import { Icon } from "../Icons.tsx";

export function SidebarFooter({
  info,
  hostAvailable,
}: {
  info: ServiceInfo | null;
  hostAvailable: boolean;
}) {
  const modelName =
    info?.host?.status === "running" && typeof info.host.model === "string"
      ? info.host.model
      : "default";
  return (
    <div className="side-foot">
      <span
        className={`foot-group${hostAvailable ? "" : " unavailable"}`}
        title={hostAvailable ? "hibo Host 运行中" : "hibo Host 不可用"}
      >
        <span className="status-dot" />
        <Icon name="server" />
      </span>
      <span className="foot-model" title="当前模型">
        <Icon name="cpu" />
        <code>{modelName}</code>
      </span>
    </div>
  );
}
