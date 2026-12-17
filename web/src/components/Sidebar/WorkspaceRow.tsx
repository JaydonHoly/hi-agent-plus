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
  onOpen,
  onScheduleClose,
  onCancelClose,
  onWorkspaceSeen,
  onNewSession,
  onSelectSession,
  onToggleMenu,
  onRenameSession,
  onDeleteSession,
}: {
  workspace: Workspace;
  seenTurns: SeenTurns;
  activeSessionId: string | null;
  activePathKey: string | null;
  isOpen: boolean;
  menuSessionId: string | null;
  onOpen: () => void;
  onScheduleClose: () => void;
  onCancelClose: () => void;
  onWorkspaceSeen: () => void;
  onNewSession: () => void;
  onSelectSession: (id: string) => void;
  onToggleMenu: (id: string | null) => void;
  onRenameSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
}) {
  const indicator = deriveWorkspaceIndicator(workspace.sessions, seenTurns);
  const isCurrent = activePathKey === workspace.key;
  const stateLabel = indicator.state === "idle" ? "" : ` · ${indicator.label}`;

  function open() {
    onCancelClose();
    onOpen();
    onWorkspaceSeen();
  }

  return (
    <div
      className={`ws-row${isOpen ? " open" : ""}${isCurrent ? " current" : ""}`}
      data-ws-key={workspace.key}
      onMouseEnter={open}
      onMouseLeave={onScheduleClose}
      onFocus={open}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          onScheduleClose();
        }
      }}
    >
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
              />
            ))
          )}
        </div>
      </div>
    </div>
  );
}
