import type { SessionSummary } from "../../types.ts";
import type { SessionIndicator } from "../../core/workspaces.ts";
import { Icon } from "../Icons.tsx";

const INDICATOR_LABELS: Record<SessionIndicator, string> = {
  idle: "空闲",
  running: "运行中",
  needs_user: "需要处理",
  completed: "已完成",
  unknown: "状态未知",
};

export function SessionRow({
  summary,
  active,
  indicator,
  menuOpen,
  onSelect,
  onToggleMenu,
  onRename,
  onDelete,
}: {
  summary: SessionSummary;
  active: boolean;
  indicator: SessionIndicator;
  menuOpen: boolean;
  onSelect: () => void;
  onToggleMenu: () => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  const label = INDICATOR_LABELS[indicator];
  return (
    <div
      className={`flyout-session${active ? " active" : ""}`}
      data-session-id={summary.session.id}
    >
      <button
        className="flyout-session-main"
        type="button"
        title={`${summary.session.title} · ${label}`}
        onClick={onSelect}
      >
        <span
          className={`status-dot ${indicator === "needs_user" ? "blocked" : indicator}`}
          title={label}
        />
        <span className="session-title">{summary.session.title}</span>
      </button>
      <button
        className="session-more"
        type="button"
        title="重命名 / 删除"
        aria-label={`会话操作：${summary.session.title}`}
        aria-haspopup="true"
        aria-expanded={menuOpen}
        onClick={(event) => {
          event.stopPropagation();
          onToggleMenu();
        }}
      >
        <Icon name="more" />
      </button>
      {menuOpen ? (
        <div className="session-menu" role="menu">
          <button type="button" role="menuitem" data-action="rename" onClick={onRename}>
            <Icon name="edit" />
            重命名
          </button>
          <button type="button" role="menuitem" data-action="delete" onClick={onDelete}>
            <Icon name="trash" />
            删除
          </button>
        </div>
      ) : null}
    </div>
  );
}
