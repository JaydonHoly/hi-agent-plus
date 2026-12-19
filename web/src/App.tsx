import { useEffect, useMemo, useSyncExternalStore } from "react";
import { AgentController, type AppState } from "./app/AgentController.ts";
import { buildWorkspaces, type StorageLike } from "./core/workspaces.ts";
import { pathKey, workspaceDisplayLabel } from "./core/format.ts";
import type { BootInfo } from "./types.ts";
import { Sidebar } from "./components/Sidebar/Sidebar.tsx";
import { Conversation } from "./components/Conversation/Conversation.tsx";
import { Composer } from "./components/Composer/Composer.tsx";
import { DialogHost } from "./components/Overlays/DialogHost.tsx";
import { ToastHost } from "./components/Overlays/ToastHost.tsx";
import { AddWorkspaceDialog } from "./components/Overlays/AddWorkspaceDialog.tsx";
import { SettingsDialog } from "./components/Overlays/SettingsDialog.tsx";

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
  connectionStatus: "connected",
  sessions: [],
  workspaces: [],
  seenTurns: {},
  active: { mode: "draft", cwd: "", sessionId: null, workspaceId: null },
  activeMeta: null,
  sessionStatus: "idle",
  blockedInfo: null,
  transcript: { entries: [] },
  transcriptVersion: 0,
  cursor: 0,
  loadingSession: false,
  loadingOlder: false,
  historyError: false,
  hasMoreHistory: false,
  submitting: false,
  attachments: [],
  composerText: "",
  composerFocusSignal: 0,
  toasts: [],
  dialog: null,
  addWorkspaceOpen: false,
  settingsOpen: false,
  modelConfig: null,
  modelConfigLoading: false,
  modelConfigError: null,
  modelSetupRequired: false,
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
        workspaces: state.workspaces,
        sessions: state.sessions,
        seenTurns: state.seenTurns,
      }),
    [state.workspaces, state.sessions, state.seenTurns],
  );

  const actions = useMemo(() => {
    if (!controller) return null;
    return {
      newSession: (path: string) => controller.startNewDraft(path),
      selectSession: (id: string) => void controller.selectSession(id),
      renameSession: (id: string) => void controller.renameSession(id),
      deleteSession: (id: string) => void controller.deleteSession(id),
      archiveSession: (id: string) => void controller.archiveSession(id),
      unarchiveSession: (id: string) => void controller.unarchiveSession(id),
      openAddWorkspace: () => controller.openAddWorkspace(),
      closeAddWorkspace: () => controller.closeAddWorkspace(),
      createWorkspace: (input: { path: string; name?: string }) => controller.createWorkspace(input),
      browseDirectories: (path?: string) => controller.browseDirectories(path),
      renameWorkspace: (id: string) => void controller.renameWorkspace(id),
      deleteWorkspace: (id: string) => void controller.deleteWorkspace(id),
      reorderWorkspaces: (ids: string[]) => void controller.reorderWorkspaces(ids),
      resume: () => void controller.resumeBlocked(),
      cancel: () => void controller.stopActive(),
      loadAttachment: (artifact: string) => controller.loadAttachment(artifact),
      openAttachment: (artifact: string) => void controller.openAttachment(artifact),
      loadOlderHistory: () => void controller.loadOlderHistory(),
      send: () => void controller.submitMessage(),
      stop: () => void controller.stopActive(),
      setComposerText: (value: string) => controller.setComposerText(value),
      attachFiles: (files: File[]) => controller.addAttachments(files),
      removeAttachment: (localId: string) => controller.removeAttachment(localId),
      info: (text: string) => controller.showToast(text),
      dismissToast: (id: string) => controller.removeToast(id),
      resolveDialog: (value: string | boolean | null) => controller.resolveDialog(value),
      openSettings: () => controller.openSettings(),
      closeSettings: () => controller.closeSettings(),
      loadModelConfig: () => controller.loadModelConfig(),
      saveModelConfig: (input: Parameters<AgentController["saveModelConfig"]>[0]) =>
        controller.saveModelConfig(input),
      discoverModels: (input: Parameters<AgentController["discoverModels"]>[0]) =>
        controller.discoverModels(input),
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
  const title = state.active.mode === "session" ? state.activeMeta?.title ?? "" : "";
  const status = state.active.mode === "session" ? state.sessionStatus : "idle";
  const modelName =
    state.info?.host?.status === "running" && typeof state.info.host.model === "string"
      ? state.info.host.model
      : "default";
  const contextKey = `${state.active.mode}:${state.active.sessionId ?? cwd}`;
  const activePathKey = state.active.mode === "session" ? pathKey(state.activeMeta?.workingDirectory ?? cwd) : cwd ? pathKey(cwd) : null;
  const cwdWorkspace = cwd
    ? state.workspaces.find((workspace) => pathKey(workspace.path) === pathKey(cwd))
    : undefined;
  const workspaceName = cwd
    ? workspaceDisplayLabel(cwdWorkspace?.name ?? "", cwdWorkspace?.path ?? cwd)
    : "";

  return (
    <>
      <div className="app" data-view={state.active.mode}>
        <Sidebar
          workspaces={workspaces}
          activeSessionId={state.active.mode === "session" ? state.active.sessionId : null}
          activePathKey={activePathKey}
          seenTurns={state.seenTurns}
          connectionStatus={state.connectionStatus}
          onNewSession={actions.newSession}
          onSelectSession={actions.selectSession}
          onRenameSession={actions.renameSession}
          onDeleteSession={actions.deleteSession}
          onArchiveSession={actions.archiveSession}
          onUnarchiveSession={actions.unarchiveSession}
          onAddWorkspace={actions.openAddWorkspace}
          onRenameWorkspace={actions.renameWorkspace}
          onDeleteWorkspace={actions.deleteWorkspace}
          onReorderWorkspaces={actions.reorderWorkspaces}
          onOpenSettings={actions.openSettings}
        />
        <main className="main">
          <Conversation
            contextKey={contextKey}
            title={title}
            status={status}
            transcript={state.transcript}
            transcriptVersion={state.transcriptVersion}
            loading={state.loadingSession}
            loadingOlder={state.loadingOlder}
            historyError={state.historyError}
            hasMoreHistory={state.hasMoreHistory}
            blockedInfo={state.blockedInfo}
            onCancel={actions.cancel}
            onResume={actions.resume}
            onLoadOlder={actions.loadOlderHistory}
            onOpenAttachment={actions.openAttachment}
            loadAttachment={actions.loadAttachment}
          />
          <div className="shrink-0 px-4 pb-4">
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
              workspaceName={workspaceName}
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
      <AddWorkspaceDialog
        open={state.addWorkspaceOpen}
        defaultPath={state.info?.defaultWorkspace ?? ""}
        onClose={actions.closeAddWorkspace}
        onCreate={actions.createWorkspace}
        onBrowse={actions.browseDirectories}
      />
      <SettingsDialog
        open={state.settingsOpen}
        info={state.info}
        modelConfig={state.modelConfig}
        modelConfigLoading={state.modelConfigLoading}
        modelConfigError={state.modelConfigError}
        setupRequired={state.modelSetupRequired}
        onLoadModelConfig={actions.loadModelConfig}
        onSaveModelConfig={actions.saveModelConfig}
        onDiscoverModels={actions.discoverModels}
        onClose={actions.closeSettings}
      />
    </>
  );
}
