import { useEffect, useRef, useState } from "react";
import type { Workspace } from "../../core/workspaces.ts";
import type { ServiceInfo } from "../../types.ts";
import { Icon } from "../Icons.tsx";
import { SidebarFooter } from "./SidebarFooter.tsx";
import { WorkspaceRow } from "./WorkspaceRow.tsx";

export function Sidebar({
  workspaces,
  activeSessionId,
  activePathKey,
  seenTurns,
  info,
  hostAvailable,
  onNewSession,
  onSelectSession,
  onRenameSession,
  onDeleteSession,
  onAddWorkspace,
  onWorkspaceSeen,
}: {
  workspaces: Workspace[];
  activeSessionId: string | null;
  activePathKey: string | null;
  seenTurns: Record<string, string>;
  info: ServiceInfo | null;
  hostAvailable: boolean;
  onNewSession: (path: string) => void;
  onSelectSession: (id: string) => void;
  onRenameSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
  onAddWorkspace: () => void;
  onWorkspaceSeen: (path: string) => void;
}) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [menuSessionId, setMenuSessionId] = useState<string | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rootRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    return () => {
      if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    };
  }, []);

  useEffect(() => {
    function onPointerDown(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (openKey === null && menuSessionId === null) return;
      if (target.closest(".ws-row") || target.closest(".side-new")) return;
      setOpenKey(null);
      setMenuSessionId(null);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (openKey === null && menuSessionId === null) return;
      const key = openKey;
      setOpenKey(null);
      setMenuSessionId(null);
      if (key) {
        const row = rootRef.current?.querySelector<HTMLElement>(
          `[data-ws-key="${CSS.escape(key)}"] .ws-item`,
        );
        row?.focus();
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openKey, menuSessionId]);

  useEffect(() => {
    if (openKey && !workspaces.some((workspace) => workspace.key === openKey)) {
      setOpenKey(null);
    }
    if (menuSessionId) {
      const exists = workspaces.some((workspace) =>
        workspace.sessions.some((item) => item.session.id === menuSessionId),
      );
      if (!exists) setMenuSessionId(null);
    }
  }, [workspaces, openKey, menuSessionId]);

  function cancelClose() {
    if (closeTimer.current !== null) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }

  function scheduleClose() {
    cancelClose();
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      setMenuSessionId(null);
      setOpenKey(null);
    }, 140);
  }

  function closeAll() {
    cancelClose();
    setOpenKey(null);
    setMenuSessionId(null);
  }

  function handleOpen(key: string) {
    cancelClose();
    setOpenKey(key);
  }

  return (
    <aside className="sidebar" ref={rootRef}>
      <div className="side-head">
        <img className="brand-icon" src="/hibo-icon.png" alt="hibo" />
        <button
          className="side-new"
          type="button"
          title="添加工作区"
          aria-label="添加工作区"
          onClick={() => {
            closeAll();
            onAddWorkspace();
          }}
        >
          <Icon name="folderPlus" />
        </button>
      </div>
      <div className="ws-sect">工作区</div>
      <nav className="ws-list" aria-label="工作区">
        {workspaces.map((workspace) => (
          <WorkspaceRow
            key={workspace.key}
            workspace={workspace}
            seenTurns={seenTurns}
            activeSessionId={activeSessionId}
            activePathKey={activePathKey}
            isOpen={openKey === workspace.key}
            menuSessionId={menuSessionId}
            onOpen={() => handleOpen(workspace.key)}
            onScheduleClose={scheduleClose}
            onCancelClose={cancelClose}
            onWorkspaceSeen={() => onWorkspaceSeen(workspace.path)}
            onNewSession={() => {
              closeAll();
              onNewSession(workspace.path);
            }}
            onSelectSession={(id) => {
              closeAll();
              onSelectSession(id);
            }}
            onToggleMenu={(id) => setMenuSessionId(id)}
            onRenameSession={(id) => {
              closeAll();
              onRenameSession(id);
            }}
            onDeleteSession={(id) => {
              closeAll();
              onDeleteSession(id);
            }}
          />
        ))}
      </nav>
      <SidebarFooter info={info} hostAvailable={hostAvailable} />
    </aside>
  );
}
