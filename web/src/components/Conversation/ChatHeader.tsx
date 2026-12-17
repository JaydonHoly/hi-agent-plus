import type { SessionStatus } from "../../types.ts";
import { Icon } from "../Icons.tsx";

const STATUS_LABELS: Record<SessionStatus, string> = {
  idle: "空闲",
  running: "运行中",
  blocked: "已阻塞",
  unknown: "Host 不可用",
};

export function ChatHeader({
  title,
  cwd,
  status,
}: {
  title: string;
  cwd: string;
  status: SessionStatus;
}) {
  return (
    <header className="chat-head">
      <div className="chat-head-left">
        <h1 title={title}>{title}</h1>
        <span
          className={`status-dot ${status}`}
          title={STATUS_LABELS[status]}
          aria-label={`会话状态：${STATUS_LABELS[status]}`}
        />
        {cwd ? (
          <span className="cwd" title={cwd}>
            <Icon name="folder" />
            <code>{cwd}</code>
          </span>
        ) : null}
      </div>
    </header>
  );
}
