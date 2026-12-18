import { useEffect, useRef, useState, type DragEvent } from "react";
import {
  deriveWorkspaceIndicator,
  sessionIndicator,
  type SeenTurns,
  type Workspace,
} from "../../core/workspaces.ts";
import { Icon } from "../Icons.tsx";
import { SessionRow } from "./SessionRow.tsx";

const WORKSPACE_INFO_DELAY_MS = 1000;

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
  const [showInfo, setShowInfo] = useState(false);
  const [flyoutPos, setFlyoutPos] = useState<{ top: number; left: number } | null>(null);
  const [workspaceMenuPos, setWorkspaceMenuPos] = useState<{ top: number; right: number } | null>(
    null,
  );
  const rootRef = useRef<HTMLDivElement | null>(null);
  const infoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const indicator = deriveWorkspaceIndicator(workspace.sessions, seenTurns);
  const isCurrent = activePathKey === workspace.key;
  const stateLabel = indicator.state === "idle" ? "" : ` · ${indicator.label}`;

  useEffect(() => {
    if (!isOpen) {
      clearInfo();
    }
  }, [isOpen]);

  useEffect(() => {
    return () => {
      if (infoTimer.current !== null) clearTimeout(infoTimer.current);
    };
  }, []);

  function clearInfo() {
    if (infoTimer.current !== null) {
      clearTimeout(infoTimer.current);
      infoTimer.current = null;
    }
    setShowInfo(false);
  }

  function beginInfoDelay() {
    if (showInfo || infoTimer.current !== null) return;
    infoTimer.current = setTimeout(() => {
      infoTimer.current = null;
      setShowInfo(true);
    }, WORKSPACE_INFO_DELAY_MS);
  }

  function open() {
    const rect = rootRef.current?.getBoundingClientRect();
    if (rect) {
      setFlyoutPos({ top: Math.max(8, rect.top - 6), left: rect.right + 10 });
    }
    onCancelClose();
    onOpen();
  }

  function formatCreatedAt(value: string): string {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    const pad = (part: number) => String(part).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  return (
    <div
      ref={rootRef}
      className={`ws-row${isOpen ? " open" : ""}${isCurrent ? " current" : ""}${workspaceMenuOpen ? " menu-open" : ""}${dragging ? " dragging" : ""}${dragOver ? " drag-over" : ""}`}
      data-ws-key={workspace.key}
      data-ws-id={workspace.id}
      onMouseEnter={open}
      onMouseLeave={() => {
        clearInfo();
        onScheduleClose();
      }}
      onFocus={open}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          clearInfo();
          onScheduleClose();
        }
      }}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      <div
        className="ws-main"
        draggable
        onMouseEnter={beginInfoDelay}
        onMouseLeave={clearInfo}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
      >
        <button
          className="ws-item"
          type="button"
          aria-label={`${workspace.label}${stateLabel}`}
          aria-haspopup="true"
          aria-expanded={isOpen}
          data-ws-state={indicator.state}
          data-breathe={indicator.breathe ? "true" : "false"}
          onClick={open}
          onKeyDown={(event) => {
            if (event.key === "ArrowRight") {
              event.preventDefault();
              open();
              const target = event.currentTarget
                .closest(".ws-row")
                ?.querySelector<HTMLElement>(".flyout-new, .flyout-session-main");
              target?.focus();
            }
          }}
        >
          <span className="ws-count">{workspace.sessions.length}</span>
          <span className="ws-name">{workspace.label}</span>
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
            const rect = event.currentTarget.getBoundingClientRect();
            setWorkspaceMenuPos({
              top: rect.bottom + 4,
              right: Math.max(8, window.innerWidth - rect.right),
            });
            onToggleWorkspaceMenu(!workspaceMenuOpen);
          }}
        >
          <Icon name="more" />
        </button>
        <span className="ws-chevron" role="button" tabIndex={-1} aria-hidden="true" onClick={open}>
          <Icon name="chevronRight" />
        </span>
        {workspaceMenuOpen && workspaceMenuPos ? (
          <div className="workspace-menu" role="menu" style={workspaceMenuPos}>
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
      <div className="ws-popover" style={flyoutPos ?? undefined}>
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
        {showInfo ? (
          <div className="flyout-workspace-card">
            <div className="flyout-workspace-name">{workspace.label}</div>
            <div className="flyout-workspace-row">
              <span className="flyout-workspace-label">地址</span>
              <code className="flyout-workspace-path">{workspace.path}</code>
            </div>
            <div className="flyout-workspace-row">
              <span className="flyout-workspace-label">创建时间</span>
              <span className="flyout-workspace-time">{formatCreatedAt(workspace.createdAt)}</span>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
