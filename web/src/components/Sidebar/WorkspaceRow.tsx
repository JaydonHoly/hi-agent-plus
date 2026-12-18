import { useState, type DragEvent } from "react";
import {
  deriveWorkspaceIndicator,
  sessionIndicator,
  type SeenTurns,
  type Workspace,
} from "../../core/workspaces.ts";
import { Icon } from "../Icons.tsx";
import { SessionRow } from "./SessionRow.tsx";

export function WorkspaceRow({
  workspace,
  seenTurns,
  activeSessionId,
  activePathKey,
  isOpen,
  menuSessionId,
  workspaceMenuOpen,
  dragging,
  dragOver,
  onOpen,
  onScheduleClose,
  onCancelClose,
  onNewSession,
  onSelectSession,
  onToggleMenu,
  onRenameSession,
  onDeleteSession,
  onArchiveSession,
  onUnarchiveSession,
  onToggleWorkspaceMenu,
  onRenameWorkspace,
  onDeleteWorkspace,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: {
  workspace: Workspace;
  seenTurns: SeenTurns;
  activeSessionId: string | null;
  activePathKey: string | null;
  isOpen: boolean;
  menuSessionId: string | null;
  workspaceMenuOpen: boolean;
  dragging: boolean;
  dragOver: boolean;
  onOpen: () => void;
  onScheduleClose: () => void;
  onCancelClose: () => void;
  onNewSession: () => void;
  onSelectSession: (id: string) => void;
  onToggleMenu: (id: string | null) => void;
  onRenameSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
  onArchiveSession: (id: string) => void;
  onUnarchiveSession: (id: string) => void;
  onToggleWorkspaceMenu: (open: boolean) => void;
  onRenameWorkspace: () => void;
  onDeleteWorkspace: () => void;
  onDragStart: (event: DragEvent<HTMLElement>) => void;
  onDragOver: (event: DragEvent<HTMLElement>) => void;
  onDrop: (event: DragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
}) {
  const [archivedOpen, setArchivedOpen] = useState(false);
  const indicator = deriveWorkspaceIndicator(workspace.sessions, seenTurns);
  const isCurrent = activePathKey === workspace.key;
  const stateLabel = indicator.state === "idle" ? "" : ` · ${indicator.label}`;

  function open() {
    onCancelClose();
    onOpen();
  }

  return (
    <div
      className={`ws-row${isOpen ? " open" : ""}${isCurrent ? " current" : ""}${dragging ? " dragging" : ""}${dragOver ? " drag-over" : ""}`}
      data-ws-key={workspace.key}
      data-ws-id={workspace.id}
      onMouseEnter={open}
      onMouseLeave={onScheduleClose}
      onFocus={open}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          onScheduleClose();
        }
      }}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      <div className="ws-main">
        <span
          className="ws-grip"
          draggable
          title="拖动排序"
          aria-hidden="true"
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
        >
          <Icon name="grip" size={14} />
        </span>
        <button
          className="ws-item"
          type="button"
          title={`${workspace.label}${stateLabel}\n${workspace.path}`}
          aria-label={`${workspace.label}${stateLabel}`}
          aria-haspopup="true"
          aria-expanded={isOpen}
          data-ws-state={indicator.state}
          data-breathe={indicator.breathe ? "true" : "false"}
          onClick={() => {
            open();
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowRight") {
              event.preventDefault();
              open();
              const target = event.currentTarget.parentElement?.querySelector<HTMLElement>(
                ".flyout-new, .flyout-session-main",
              );
              target?.focus();
            }
          }}
        >
          <span className="ws-tile">
            <Icon name="folder" />
          </span>
          <span className="ws-name">{workspace.label}</span>
          <span className="ws-count">{workspace.sessions.length}</span>
          <Icon name="chevronRight" className="ws-chevron" />
        </button>
        <button
          className="ws-more"
          type="button"
          title="工作区操作"
          aria-label={`工作区操作：${workspace.label}`}
          aria-haspopup="true"
          aria-expanded={workspaceMenuOpen}
          onClick={(event) => {
            event.stopPropagation();
            onToggleWorkspaceMenu(!workspaceMenuOpen);
          }}
        >
          <Icon name="more" />
        </button>
        {workspaceMenuOpen ? (
          <div className="workspace-menu" role="menu">
            <button type="button" role="menuitem" data-action="rename" onClick={onRenameWorkspace}>
              <Icon name="edit" />
              重命名
            </button>
            {!workspace.isDefault ? (
              <button
                type="button"
                role="menuitem"
                data-action="delete"
                onClick={onDeleteWorkspace}
              >
                <Icon name="trash" />
                删除
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="ws-flyout" role="group" aria-label={`${workspace.label} 会话`}>
        <button
          className="flyout-new"
          type="button"
          title={`在 ${workspace.label} 新建会话`}
          onClick={() => {
            onNewSession();
          }}
        >
          <Icon name="plus" />
          <span>新建会话</span>
        </button>
        <div className="flyout-sessions">
          {workspace.sessions.length === 0 ? (
            <div className="flyout-empty">暂无会话</div>
          ) : (
            workspace.sessions.map((summary) => (
              <SessionRow
                key={summary.session.id}
                summary={summary}
                active={activeSessionId === summary.session.id}
                indicator={sessionIndicator(summary, seenTurns)}
                menuOpen={menuSessionId === summary.session.id}
                onSelect={() => onSelectSession(summary.session.id)}
                onToggleMenu={() =>
                  onToggleMenu(menuSessionId === summary.session.id ? null : summary.session.id)
                }
                onRename={() => onRenameSession(summary.session.id)}
                onDelete={() => onDeleteSession(summary.session.id)}
                onArchive={() => onArchiveSession(summary.session.id)}
              />
            ))
          )}
        </div>
        {workspace.archivedSessions.length > 0 ? (
          <div className="flyout-archived">
            <button
              className="archived-toggle"
              type="button"
              aria-expanded={archivedOpen}
              onClick={() => setArchivedOpen((value) => !value)}
            >
              <Icon name="chevronDown" className={archivedOpen ? "open" : ""} size={14} />
              <span>已归档 ({workspace.archivedSessions.length})</span>
            </button>
            {archivedOpen ? (
              <div className="archived-list">
                {workspace.archivedSessions.map((summary) => (
                  <SessionRow
                    key={summary.session.id}
                    summary={summary}
                    archived
                    active={false}
                    indicator="idle"
                    menuOpen={false}
                    onSelect={() => undefined}
                    onToggleMenu={() => undefined}
                    onRename={() => undefined}
                    onDelete={() => undefined}
                    onArchive={() => undefined}
                    onUnarchive={() => onUnarchiveSession(summary.session.id)}
                  />
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
