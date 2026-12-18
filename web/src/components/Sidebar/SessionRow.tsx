import { useState } from "react";
import type { SessionSummary } from "../../types.ts";
import type { SessionIndicator } from "../../core/workspaces.ts";
import { sessionAgeText } from "../../core/format.ts";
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
  archived = false,
  onSelect,
  onToggleMenu,
  onRename,
  onDelete,
  onArchive,
  onUnarchive,
}: {
  summary: SessionSummary;
  active: boolean;
  indicator: SessionIndicator;
  menuOpen: boolean;
  archived?: boolean;
  onSelect: () => void;
  onToggleMenu: () => void;
  onRename: () => void;
  onDelete: () => void;
  onArchive: () => void;
  onUnarchive?: () => void;
}) {
  const label = INDICATOR_LABELS[indicator];
  const age = sessionAgeText(summary.session.createdAt);
  const [menuPos, setMenuPos] = useState<{ top: number; right: number } | null>(null);
  if (archived) {
    return (
      <div className="flyout-session archived" data-session-id={summary.session.id}>
        <span className="session-title" title={summary.session.title}>
          {summary.session.title}
        </span>
        <div className="session-meta">
          <span className="session-age">{age}</span>
          <div className="session-actions">
            <button
              className="session-unarchive"
              type="button"
              title="取消归档"
              aria-label={`取消归档：${summary.session.title}`}
              onClick={onUnarchive}
            >
              <Icon name="unarchive" />
            </button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div
      className={`flyout-session${active ? " active" : ""}${menuOpen ? " menu-open" : ""}`}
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
      <div className="session-meta">
        <span className="session-age">{age}</span>
        <div className="session-actions">
          <button
            className="session-archive"
            type="button"
            title="归档会话"
            aria-label={`归档会话：${summary.session.title}`}
            onClick={(event) => {
              event.stopPropagation();
              onArchive();
            }}
          >
            <Icon name="archive" />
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
              const rect = event.currentTarget.getBoundingClientRect();
              setMenuPos({
                top: rect.bottom + 4,
                right: Math.max(8, window.innerWidth - rect.right),
              });
              onToggleMenu();
            }}
          >
            <Icon name="more" />
          </button>
        </div>
      </div>
      {menuOpen && menuPos ? (
        <div className="session-menu" role="menu" style={menuPos}>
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
