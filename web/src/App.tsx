import { useEffect, useMemo, useSyncExternalStore } from "react";
import { AgentController, type AppState } from "./app/AgentController.ts";
import { buildWorkspaces, type StorageLike } from "./core/workspaces.ts";
import { pathKey, workspaceLabel } from "./core/format.ts";
import type { BootInfo } from "./types.ts";
import { Sidebar } from "./components/Sidebar/Sidebar.tsx";
import { Conversation } from "./components/Conversation/Conversation.tsx";
import { Composer } from "./components/Composer/Composer.tsx";
import { DialogHost } from "./components/Overlays/DialogHost.tsx";
import { ToastHost } from "./components/Overlays/ToastHost.tsx";

function browserStorage(): StorageLike {
  return {
    getItem(key) {
      try {
        return window.localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    setItem(key, value) {
      try {
        window.localStorage.setItem(key, value);
      } catch {
        // Storage can be unavailable in private contexts.
      }
    },
    removeItem(key) {
      try {
        window.localStorage.removeItem(key);
      } catch {
        // Storage can be unavailable in private contexts.
      }
    },
  };
}

const EMPTY_STATE: AppState = {
  ready: false,
  fatalError: null,
  info: null,
  hostAvailable: true,
  hostMessage: "",
  sessions: [],
  extraWorkspaces: [],
  seenTurns: {},
  active: { mode: "draft", cwd: "", sessionId: null },
  activeMeta: null,
  sessionStatus: "idle",
  blockedInfo: null,
  transcript: { entries: [] },
  transcriptVersion: 0,
  cursor: 0,
  loadingSession: false,
  hostRestarting: false,
  submitting: false,
  attachments: [],
  composerText: "",
  composerFocusSignal: 0,
  toasts: [],
  dialog: null,
};

function noopSubscribe(): () => void {
  return () => {};
}

function getEmptyState(): AppState {
  return EMPTY_STATE;
}

export function App({ boot }: { boot: BootInfo | null | undefined }) {
  const validBoot = boot && typeof boot.token === "string" && boot.token.length > 0 ? boot : null;
  const controller = useMemo(
    () => (validBoot ? new AgentController({ boot: validBoot, storage: browserStorage() }) : null),
    [validBoot],
  );
  const state = useSyncExternalStore(
    controller ? controller.subscribe : noopSubscribe,
    controller ? controller.getState : getEmptyState,
  );

  useEffect(() => {
    if (!controller) return;
    void controller.init();
    return () => controller.dispose();
  }, [controller]);

  const workspaces = useMemo(
    () =>
      buildWorkspaces({
        sessions: state.sessions,
        extraWorkspaces: state.extraWorkspaces,
        defaultWorkspace: state.info?.defaultWorkspace ?? state.active.cwd,
      }),
    [state.sessions, state.extraWorkspaces, state.info?.defaultWorkspace, state.active.cwd],
  );

  const actions = useMemo(() => {
    if (!controller) return null;
    return {
      newSession: (path: string) => controller.startNewDraft(path),
      selectSession: (id: string) => void controller.selectSession(id),
      renameSession: (id: string) => void controller.renameSession(id),
      deleteSession: (id: string) => void controller.deleteSession(id),
      addWorkspace: () => void controller.addWorkspace(),
      markWorkspaceSeen: (path: string) => controller.markSeenWorkspace(path),
      restartHost: () => void controller.restartHost(),
      resume: () => void controller.resumeBlocked(),
      cancel: () => void controller.stopActive(),
      quickPrompt: (text: string) => controller.quickPrompt(text),
      send: () => void controller.submitMessage(),
      stop: () => void controller.stopActive(),
      setComposerText: (value: string) => controller.setComposerText(value),
      attachFiles: (files: File[]) => controller.addAttachments(files),
      removeAttachment: (localId: string) => controller.removeAttachment(localId),
      info: (text: string) => controller.showToast(text),
      dismissToast: (id: string) => controller.removeToast(id),
      resolveDialog: (value: string | boolean | null) => controller.resolveDialog(value),
    };
  }, [controller]);

  if (!boot || !validBoot || !controller || !actions) {
    return (
      <div className="fatal-state">
        <h2>hibo 无法加载</h2>
        <p>页面启动信息缺失。请通过 hips serve 打开页面。</p>
      </div>
    );
  }

  if (state.fatalError) {
    return (
      <div className="fatal-state">
        <h2>hibo 无法加载</h2>
        <p>{state.fatalError}</p>
        <button className="dialog-btn primary" type="button" onClick={() => location.reload()}>
          重新加载
        </button>
      </div>
    );
  }

  if (!state.ready) {
    return (
      <div className="fatal-state" aria-busy="true">
        <h2>hibo</h2>
        <p>正在加载本地会话…</p>
      </div>
    );
  }

  const cwd =
    state.active.mode === "session"
      ? state.activeMeta?.workingDirectory ?? state.active.cwd
      : state.active.cwd;
  const title = state.active.mode === "session" ? state.activeMeta?.title ?? "新会话" : "新会话";
  const status = state.active.mode === "session" ? state.sessionStatus : "idle";
  const modelName =
    state.info?.host?.status === "running" && typeof state.info.host.model === "string"
      ? state.info.host.model
      : "default";
  const contextKey = `${state.active.mode}:${state.active.sessionId ?? cwd}`;
  const activePathKey = state.active.mode === "session" ? pathKey(state.activeMeta?.workingDirectory ?? cwd) : cwd ? pathKey(cwd) : null;

  return (
    <>
      <div className="app" data-view={state.active.mode}>
        <Sidebar
          workspaces={workspaces}
          activeSessionId={state.active.mode === "session" ? state.active.sessionId : null}
          activePathKey={activePathKey}
          seenTurns={state.seenTurns}
          info={state.info}
          hostAvailable={state.hostAvailable}
          onNewSession={actions.newSession}
          onSelectSession={actions.selectSession}
          onRenameSession={actions.renameSession}
          onDeleteSession={actions.deleteSession}
          onAddWorkspace={actions.addWorkspace}
          onWorkspaceSeen={actions.markWorkspaceSeen}
        />
        <main className="main">
          <Conversation
            contextKey={contextKey}
            title={title}
            cwd={cwd}
            status={status}
            transcript={state.transcript}
            transcriptVersion={state.transcriptVersion}
            loading={state.loadingSession}
            blockedInfo={state.blockedInfo}
            hostAvailable={state.hostAvailable}
            hostMessage={state.hostMessage}
            restartingHost={state.hostRestarting}
            onRestartHost={actions.restartHost}
            onCancel={actions.cancel}
            onResume={actions.resume}
            onQuickPrompt={actions.quickPrompt}
          />
          <div className="composer-wrap">
            <Composer
              value={state.composerText}
              onChange={actions.setComposerText}
              onSend={actions.send}
              onStop={actions.stop}
              onAttachFiles={actions.attachFiles}
              onRemoveAttachment={actions.removeAttachment}
              onInfo={actions.info}
              running={state.active.mode === "session" && state.sessionStatus === "running"}
              blocked={state.active.mode === "session" && state.sessionStatus === "blocked"}
              hostAvailable={state.hostAvailable}
              submitting={state.submitting}
              loadingSession={state.loadingSession}
              workspaceName={cwd ? workspaceLabel(cwd, state.info?.defaultWorkspace ?? cwd) : ""}
              workspacePath={cwd}
              modelName={modelName}
              attachments={state.attachments}
              focusSignal={state.composerFocusSignal}
            />
          </div>
        </main>
      </div>
      <ToastHost toasts={state.toasts} onDismiss={actions.dismissToast} />
      <DialogHost dialog={state.dialog} onResolve={actions.resolveDialog} />
    </>
  );
}
