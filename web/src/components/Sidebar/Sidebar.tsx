import { useEffect, useRef, useState, type DragEvent } from "react";
import type { Workspace } from "../../core/workspaces.ts";
import type { ConnectionStatus } from "../../types.ts";
import { Icon } from "../Icons.tsx";
import { SidebarFooter } from "./SidebarFooter.tsx";
import { WorkspaceRow } from "./WorkspaceRow.tsx";

export function Sidebar({
  workspaces,
  activeSessionId,
  activePathKey,
  seenTurns,
  connectionStatus,
  onNewSession,
  onSelectSession,
  onRenameSession,
  onDeleteSession,
  onArchiveSession,
  onUnarchiveSession,
  onAddWorkspace,
  onRenameWorkspace,
  onDeleteWorkspace,
  onReorderWorkspaces,
  onOpenSettings,
}: {
  workspaces: Workspace[];
  activeSessionId: string | null;
  activePathKey: string | null;
  seenTurns: Record<string, string>;
  connectionStatus: ConnectionStatus;
  onNewSession: (path: string) => void;
  onSelectSession: (id: string) => void;
  onRenameSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
  onArchiveSession: (id: string) => void;
  onUnarchiveSession: (id: string) => void;
  onAddWorkspace: () => void;
  onRenameWorkspace: (id: string) => void;
  onDeleteWorkspace: (id: string) => void;
  onReorderWorkspaces: (ids: string[]) => void;
  onOpenSettings: () => void;
}) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [menuSessionId, setMenuSessionId] = useState<string | null>(null);
  const [menuWorkspaceKey, setMenuWorkspaceKey] = useState<string | null>(null);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [dropKey, setDropKey] = useState<string | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rootRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    return () => {
      if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!openKey) return;
    const onResize = () => setOpenKey(null);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [openKey]);

  useEffect(() => {
    function onPointerDown(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (openKey === null && menuSessionId === null && menuWorkspaceKey === null) return;
      if (menuSessionId !== null || menuWorkspaceKey !== null) {
        if (
          !target.closest(".workspace-menu") &&
          !target.closest(".session-menu") &&
          !target.closest(".ws-more") &&
          !target.closest(".session-more")
        ) {
          setMenuSessionId(null);
          setMenuWorkspaceKey(null);
        }
      }
      if (openKey !== null && !target.closest(".ws-row") && !target.closest(".side-new")) {
        setOpenKey(null);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (openKey === null && menuSessionId === null && menuWorkspaceKey === null) return;
      const key = openKey;
      setOpenKey(null);
      setMenuSessionId(null);
      setMenuWorkspaceKey(null);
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
  }, [openKey, menuSessionId, menuWorkspaceKey]);

  useEffect(() => {
    if (openKey && !workspaces.some((workspace) => workspace.key === openKey)) {
      setOpenKey(null);
    }
    if (menuWorkspaceKey && !workspaces.some((workspace) => workspace.key === menuWorkspaceKey)) {
      setMenuWorkspaceKey(null);
    }
    if (menuSessionId) {
      const exists = workspaces.some((workspace) =>
        workspace.sessions.some((item) => item.session.id === menuSessionId),
      );
      if (!exists) setMenuSessionId(null);
    }
  }, [workspaces, openKey, menuSessionId, menuWorkspaceKey]);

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
    setMenuWorkspaceKey(null);
  }

  function handleOpen(key: string) {
    if (draggingKey) return;
    cancelClose();
    setOpenKey(key);
  }

  function handleDragStart(event: DragEvent<HTMLElement>, key: string) {
    setDraggingKey(key);
    closeAll();
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", key);
  }

  function handleDragOver(event: DragEvent<HTMLElement>, key: string) {
    if (!draggingKey || draggingKey === key) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setDropKey(key);
  }

  function handleDrop(event: DragEvent<HTMLElement>, targetKey: string) {
    event.preventDefault();
    const sourceKey = draggingKey;
    setDraggingKey(null);
    setDropKey(null);
    if (!sourceKey || sourceKey === targetKey) return;
    const from = workspaces.findIndex((workspace) => workspace.key === sourceKey);
    const to = workspaces.findIndex((workspace) => workspace.key === targetKey);
    if (from < 0 || to < 0) return;
    const next = [...workspaces];
    const [moved] = next.splice(from, 1);
    if (!moved) return;
    const targetIndex = from < to ? to - 1 : to;
    next.splice(targetIndex, 0, moved);
    onReorderWorkspaces(next.map((workspace) => workspace.id));
  }

  return (
    <aside className="sidebar" ref={rootRef}>
      <div className="side-head">
        <img className="brand-icon" src="/hibo-icon.png" alt="hibo" />
      </div>
      <div className="ws-sect">
        <span>工作区</span>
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
          <Icon name="plus" />
        </button>
      </div>
      <nav
        className="ws-list"
        aria-label="工作区"
        onScroll={() => {
          if (openKey) setOpenKey(null);
        }}
      >
        {workspaces.map((workspace) => (
          <WorkspaceRow
            key={workspace.id}
            workspace={workspace}
            seenTurns={seenTurns}
            activeSessionId={activeSessionId}
            activePathKey={activePathKey}
            isOpen={openKey === workspace.key}
            menuSessionId={menuSessionId}
            workspaceMenuOpen={menuWorkspaceKey === workspace.key}
            dragging={draggingKey === workspace.key}
            dragOver={dropKey === workspace.key}
            onOpen={() => handleOpen(workspace.key)}
            onScheduleClose={scheduleClose}
            onCancelClose={cancelClose}
            onNewSession={() => {
              closeAll();
              onNewSession(workspace.path);
            }}
            onSelectSession={(id) => {
              closeAll();
              onSelectSession(id);
            }}
            onToggleMenu={(id) => {
              setMenuWorkspaceKey(null);
              setMenuSessionId(id);
            }}
            onRenameSession={(id) => {
              closeAll();
              onRenameSession(id);
            }}
            onDeleteSession={(id) => {
              closeAll();
              onDeleteSession(id);
            }}
            onArchiveSession={(id) => onArchiveSession(id)}
            onUnarchiveSession={(id) => onUnarchiveSession(id)}
            onToggleWorkspaceMenu={(open) => {
              setMenuSessionId(null);
              setMenuWorkspaceKey(open ? workspace.key : null);
            }}
            onRenameWorkspace={() => {
              closeAll();
              onRenameWorkspace(workspace.id);
            }}
            onDeleteWorkspace={() => {
              closeAll();
              onDeleteWorkspace(workspace.id);
            }}
            onDragStart={(event) => handleDragStart(event, workspace.key)}
            onDragOver={(event) => handleDragOver(event, workspace.key)}
            onDrop={(event) => handleDrop(event, workspace.key)}
            onDragEnd={() => {
              setDraggingKey(null);
              setDropKey(null);
            }}
          />
        ))}
      </nav>
      <SidebarFooter
        connectionStatus={connectionStatus}
        onOpenSettings={() => {
          closeAll();
          onOpenSettings();
        }}
      />
    </aside>
  );
}
