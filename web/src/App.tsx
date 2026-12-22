import { useEffect, useMemo, useSyncExternalStore } from "react";
import { AgentController, type AppState } from "./app/AgentController.ts";
import { buildWorkspaces, type StorageLike } from "./core/workspaces.ts";
import { pathKey } from "./core/format.ts";
import type { BootInfo } from "./types.ts";
import {
  AppWindowIcon,
  ExternalLinkIcon,
  FolderIcon,
  FolderOpenIcon,
  MessageSquareIcon,
  SparklesIcon,
} from "lucide-react";
import { Sidebar } from "./components/Sidebar/Sidebar.tsx";
import {
  Composer,
  EmptyState,
  TimelineChat,
  TimelineProvider,
  createTimelineStore,
  type ComposerMenuGroup,
} from "hibo-dialogue-ui";
import { THINKING_OPTIONS } from "./core/model-presets.ts";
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

const EMPTY_TIMELINE_STORE = createTimelineStore([], { batching: false });

const EMPTY_STATE: AppState = {
  ready: false,
  fatalError: null,
  info: null,
  hostAvailable: true,
  hostMessage: "",
  connectionStatus: "connected",
  sessions: [],
  workspaces: [],
  skills: [],
  seenTurns: {},
  active: { mode: "draft", cwd: "", sessionId: null, workspaceId: null },
  activeMeta: null,
  sessionStatus: "idle",
  blockedInfo: null,
  timelineStore: EMPTY_TIMELINE_STORE,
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

  const composerMentionGroups = useMemo<ComposerMenuGroup[]>(() => {
    const groups: ComposerMenuGroup[] = [];
    const sessionItems = [...state.sessions]
      .filter((item) => !item.session.archived)
      .sort((left, right) =>
        right.session.updatedAt.localeCompare(left.session.updatedAt),
      )
      .slice(0, 8)
      .map((item) => {
        const workspace = workspaces.find(
          (entry) => entry.id === item.session.workspaceId,
        );
        const status =
          item.status === "running"
            ? "运行中"
            : item.status === "blocked"
              ? "已阻塞"
              : null;
        return {
          id: `session:${item.session.id}`,
          label: item.session.title || "未命名会话",
          description: [
            workspace?.label ?? item.session.workingDirectory,
            status,
          ]
            .filter(Boolean)
            .join(" · "),
          icon: <MessageSquareIcon className="size-3.5" />,
          keywords: [item.session.workingDirectory, workspace?.label ?? ""],
        };
      });
    if (sessionItems.length > 0) {
      groups.push({ id: "sessions", label: "会话", items: sessionItems });
    }
    if (workspaces.length > 0) {
      groups.push({
        id: "workspaces",
        label: "工作区",
        items: workspaces.map((workspace) => ({
          id: `workspace:${workspace.id}`,
          label: workspace.label,
          description: workspace.path,
          icon: <FolderIcon className="size-3.5" />,
          keywords: [workspace.path],
        })),
      });
    }
    return groups;
  }, [state.sessions, workspaces]);

  const composerCommandGroups = useMemo<ComposerMenuGroup[]>(() => {
    if (state.skills.length === 0) return [];
    return [
      {
        id: "skills",
        label: "技能",
        items: state.skills.map((skill) => ({
          id: `skill:${skill.name}`,
          label: skill.name,
          description: skill.description || "技能",
          icon: <SparklesIcon className="size-3.5" />,
          keywords: [skill.description],
        })),
      },
    ];
  }, [state.skills]);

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
      dismissToast: (id: string) => controller.removeToast(id),
      resolveDialog: (value: string | boolean | null) => controller.resolveDialog(value),
      openSettings: () => controller.openSettings(),
      closeSettings: () => controller.closeSettings(),
      loadModelConfig: () => controller.loadModelConfig(),
      saveModelConfig: (input: Parameters<AgentController["saveModelConfig"]>[0]) =>
        controller.saveModelConfig(input),
      discoverModels: (input: Parameters<AgentController["discoverModels"]>[0]) =>
        controller.discoverModels(input),
      switchModel: (model: string) => controller.switchModel(model),
      switchThinking: (thinking: Parameters<AgentController["switchThinking"]>[0]) =>
        controller.switchThinking(thinking),
      resolveDeliverableUrl: (filePath: string) =>
        controller.resolveDeliverableUrl(filePath),
      resolveFileLink: (href: string) => controller.resolveFileLink(href),
      fileLinkError: (href: string) => controller.showFileLinkError(href),
      resolveDeliverableIcon: (filePath: string) =>
        controller.resolveDeliverableIcon(filePath),
      openDeliverableWithDefaultApp: (filePath: string) =>
        controller.openDeliverableWithDefaultApp(filePath),
      revealDeliverable: (filePath: string) => controller.revealDeliverable(filePath),
      openDeliverableWithOtherApp: (filePath: string) =>
        controller.openDeliverableWithOtherApp(filePath),
      openDeliverableInBrowser: (filePath: string) =>
        controller.openDeliverableInBrowser(filePath),
      downloadDeliverable: (filePath: string, fileName: string) =>
        controller.downloadDeliverable(filePath, fileName),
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
  const activePathKey = state.active.mode === "session" ? pathKey(state.activeMeta?.workingDirectory ?? cwd) : cwd ? pathKey(cwd) : null;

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
          <TimelineProvider
            locale="zh-CN"
            theme="light"
            loadAttachment={actions.loadAttachment}
            onOpenAttachment={actions.openAttachment}
            onOpenDeliverableExternal={(item) =>
              item.path
                ? actions.openDeliverableWithDefaultApp(item.path)
                : undefined
            }
            onDownloadDeliverable={(item) =>
              item.path
                ? actions.downloadDeliverable(item.path, item.name)
                : undefined
            }
            resolveDeliverableAppIcon={(item) =>
              item.path ? actions.resolveDeliverableIcon(item.path) : null
            }
            deliverableActions={[
              {
                id: "browser",
                label: "在浏览器中打开",
                icon: <ExternalLinkIcon className="size-3.5" />,
                onSelect: (item) =>
                  item.path
                    ? actions.openDeliverableInBrowser(item.path)
                    : undefined,
              },
              {
                id: "reveal",
                label: "在文件资源管理器中显示",
                icon: <FolderOpenIcon className="size-3.5" />,
                onSelect: (item) =>
                  item.path ? actions.revealDeliverable(item.path) : undefined,
              },
              {
                id: "openWith",
                label: "用其他应用打开…",
                icon: <AppWindowIcon className="size-3.5" />,
                onSelect: (item) =>
                  item.path
                    ? actions.openDeliverableWithOtherApp(item.path)
                    : undefined,
              },
            ]}
            fileBrowser={{
              enabled: true,
              resolveUrl: (file) =>
                file.path
                  ? actions.resolveDeliverableUrl(file.path)
                  : Promise.resolve(""),
              resolveLink: (href) => actions.resolveFileLink(href),
              onOpenExternal: (url) => {
                if (typeof window !== "undefined") {
                  window.open(
                    new URL(url, window.location.origin).toString(),
                    "_blank",
                    "noopener,noreferrer",
                  );
                }
              },
              onUnresolvedLink: (href) => actions.fileLinkError(href),
            }}
            slots={{
              empty: <EmptyState title="今天想做什么？" />,
              composer: (
                <Composer
                  value={state.composerText}
                  onChange={actions.setComposerText}
                  onSend={actions.send}
                  onStop={actions.stop}
                  onAttachFiles={actions.attachFiles}
                  onRemoveAttachment={actions.removeAttachment}
                  attachments={state.attachments.map((item) => ({
                    id: item.localId,
                    name: item.name,
                    size: item.size,
                    mediaType: item.mediaType,
                    artifact: item.attachmentId,
                    uploading: item.status === "uploading",
                    error: item.status === "error" ? item.error ?? "上传失败" : null,
                  }))}
                  loadAttachment={actions.loadAttachment}
                  onOpenAttachment={actions.openAttachment}
                  mentionGroups={composerMentionGroups}
                  commandGroups={
                    composerCommandGroups.length > 0 ? composerCommandGroups : undefined
                  }
                  model={state.modelConfig?.model ?? null}
                  modelConfigured={
                    !state.modelSetupRequired && Boolean(state.modelConfig?.model)
                  }
                  onDiscoverModels={() => {
                    const config = state.modelConfig;
                    if (!config) {
                      return Promise.resolve({
                        ok: false,
                        models: [],
                        error: "模型尚未配置",
                      });
                    }
                    return actions.discoverModels({
                      provider: config.provider,
                      baseUrl: config.baseUrl,
                    });
                  }}
                  onSwitchModel={actions.switchModel}
                  thinking={state.modelConfig?.thinking ?? "off"}
                  thinkingOptions={THINKING_OPTIONS}
                  onSwitchThinking={(thinking) =>
                    actions.switchThinking(
                      thinking as Parameters<typeof actions.switchThinking>[0],
                    )
                  }
                  onOpenSettings={actions.openSettings}
                  running={
                    state.active.mode === "session" &&
                    state.sessionStatus === "running"
                  }
                  blocked={
                    state.active.mode === "session" &&
                    state.sessionStatus === "blocked"
                  }
                  hostAvailable={state.hostAvailable}
                  submitting={state.submitting}
                  loadingSession={state.loadingSession}
                  focusSignal={state.composerFocusSignal}
                />
              ),
            }}
          >
            <TimelineChat
              store={state.timelineStore}
              title={title}
              status={status}
              blockedInfo={state.blockedInfo}
              loading={state.loadingSession}
              loadingOlder={state.loadingOlder}
              historyError={state.historyError}
              hasMoreHistory={state.hasMoreHistory}
              onLoadOlder={actions.loadOlderHistory}
              onCancel={actions.cancel}
              onResume={actions.resume}
              className="flex-1"
            />
          </TimelineProvider>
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
