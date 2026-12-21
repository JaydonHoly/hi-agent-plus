import assert from "node:assert/strict";
import test from "node:test";
import {
  autoTitle,
  normalizePath,
  pathKey,
  sessionAgeText,
  stripWorkingDirectoryPrefix,
  workspaceDisplayLabel,
} from "../../web/src/core/format.ts";
import {
  buildWorkspaces,
  deriveWorkspaceIndicator,
  isUnreadCompleted,
  lastTurnFromSnapshot,
  loadResumedTurns,
  loadSeenTurns,
  markSessionSeen,
  pruneResumedTurns,
  pruneSeenTurns,
  saveResumedTurns,
  saveSeenTurns,
  sessionIndicator,
} from "../../web/src/core/workspaces.ts";
import {
  PROVIDER_PRESETS,
  detectPreset,
  needsModelSetup,
} from "../../web/src/core/model-presets.ts";

const T0 = "2026-12-17T03:00:00.000Z";

function makeSession(id, options = {}) {
  const cwd = options.cwd ?? "D:\\work\\default";
  const updatedAt = options.updatedAt ?? T0;
  return {
    session: {
      schemaVersion: 1,
      id,
      title: options.title ?? id,
      workingDirectory: cwd,
      workspaceId: options.workspaceId ?? "default",
      archived: options.archived ?? false,
      createdAt: updatedAt,
      updatedAt,
    },
    status: options.status ?? "idle",
    lastTurn: options.lastTurn ?? null,
  };
}

function completed(turnId) {
  return { turnId, status: "completed" };
}

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(key, String(value));
    },
    removeItem(key) {
      data.delete(key);
    },
  };
}

test("format helpers strip workspace context and derive stable session titles", () => {
  assert.equal(stripWorkingDirectoryPrefix("[当前工作目录：D:\\work\\app]\n检查项目"), "检查项目");
  assert.equal(stripWorkingDirectoryPrefix("没有前缀"), "没有前缀");

  assert.equal(autoTitle("  第一行\t\n  第二行  "), "第一行 第二行");
  assert.equal(autoTitle("[当前工作目录：D:\\work]\n  你好  "), "你好");
  assert.equal(autoTitle("", [{ name: "notes.txt" }]), "notes.txt");
  assert.equal(autoTitle("", []), "新会话");
  const long = "很".repeat(30);
  assert.equal(autoTitle(long), `${"很".repeat(24)}…`);

  assert.equal(normalizePath("D:\\projects\\app\\"), "D:\\projects\\app");
  assert.equal(normalizePath("d:/projects/app/"), "d:/projects/app");
  assert.equal(normalizePath("D:\\"), "D:\\");
  assert.equal(pathKey("D:/Projects/App/"), pathKey("d:\\projects\\app"));
  assert.equal(workspaceDisplayLabel("  我的项目 ", "D:\\Projects\\App"), "我的项目");
  assert.equal(workspaceDisplayLabel("", "D:\\Projects\\Client"), "Client");
  assert.equal(workspaceDisplayLabel("  ", "/opt/app/"), "app");

  const now = Date.parse("2026-12-18T03:00:00.000Z");
  assert.equal(sessionAgeText("2026-12-18T02:59:30.000Z", now), "刚刚");
  assert.equal(sessionAgeText("2026-12-18T02:55:00.000Z", now), "5分钟前");
  assert.equal(sessionAgeText("2026-12-17T22:00:00.000Z", now), "5小时前");
  assert.equal(sessionAgeText("2026-12-17T03:00:00.000Z", now), "1天前");
  assert.equal(sessionAgeText("2026-12-15T03:00:00.000Z", now), "3天前");
  assert.equal(sessionAgeText("not-a-date", now), "");
});

test("model presets default to DeepSeek and detect missing API key setup", () => {
  assert.equal(PROVIDER_PRESETS[0]?.id, "deepseek");
  const base = {
    provider: "openai-compatible",
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    apiKeyConfigured: true,
    configPath: "/tmp/config.toml",
  };
  assert.equal(detectPreset(base.provider, base.baseUrl), "deepseek");
  assert.equal(needsModelSetup({ ...base, apiKeyConfigured: false }), true);
  assert.equal(needsModelSetup(base), false);
  assert.equal(needsModelSetup(null), true);
  assert.equal(
    needsModelSetup({
      ...base,
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKeyConfigured: false,
    }),
    false,
  );
  assert.equal(
    needsModelSetup({
      ...base,
      baseUrl: "http://127.0.0.1:8080/v1",
      apiKeyConfigured: false,
    }),
    false,
  );
});

test("workspace grouping, rings, and seen-turn bookkeeping follow the status priority", () => {
  const defaultDir = "D:\\work\\default";
  const extraDir = "D:\\work\\extra";
  const projectDir = "D:\\work\\project";
  const workspaceMetas = [
    { schemaVersion: 1, id: "default", name: "默认目录", path: defaultDir, createdAt: T0 },
    { schemaVersion: 1, id: "w_extra", name: "", path: extraDir, createdAt: T0 },
    { schemaVersion: 1, id: "w_project", name: "项目", path: projectDir, createdAt: T0 },
  ];
  const sessions = [
    makeSession("s_default_old", {
      cwd: defaultDir,
      updatedAt: "2026-12-17T01:00:00.000Z",
    }),
    makeSession("s_project", {
      cwd: projectDir,
      workspaceId: "w_project",
      updatedAt: "2026-12-17T04:00:00.000Z",
      lastTurn: completed("t1"),
    }),
    makeSession("s_default_new", {
      cwd: defaultDir,
      updatedAt: "2026-12-17T03:00:00.000Z",
    }),
    makeSession("s_archived", {
      cwd: projectDir,
      workspaceId: "w_project",
      archived: true,
      updatedAt: "2026-12-17T05:00:00.000Z",
    }),
  ];
  const workspaces = buildWorkspaces({
    workspaces: workspaceMetas,
    sessions,
    seenTurns: {},
  });
  assert.deepEqual(
    workspaces.map((workspace) => workspace.label),
    ["默认目录", "extra", "项目"],
  );
  assert.deepEqual(
    workspaces[0].sessions.map((item) => item.session.id),
    ["s_default_new", "s_default_old"],
  );
  assert.equal(workspaces[1].sessions.length, 0);
  assert.deepEqual(
    workspaces[2].archivedSessions.map((item) => item.session.id),
    ["s_archived"],
  );
  assert.equal(workspaces[2].sessions.length, 1);

  const seen = markSessionSeen({}, sessions[1]);
  assert.deepEqual(seen, { s_project: "t1" });
  assert.equal(isUnreadCompleted(sessions[1], seen), false);
  assert.equal(isUnreadCompleted(sessions[1], {}), true);

  const running = makeSession("s_run", { status: "running" });
  const blocked = makeSession("s_blocked", { status: "blocked" });
  const unread = makeSession("s_done", { lastTurn: completed("t2") });
  const cancel = makeSession("s_cancel", { lastTurn: { turnId: "t3", status: "canceled" } });
  const failed = makeSession("s_fail", { lastTurn: { turnId: "t4", status: "failed" } });

  assert.deepEqual(deriveWorkspaceIndicator([running], {}), {
    state: "running",
    breathe: true,
    label: "运行中",
  });
  assert.deepEqual(deriveWorkspaceIndicator([blocked, running], {}), {
    state: "needs_user",
    breathe: true,
    label: "需要处理",
  });
  assert.deepEqual(deriveWorkspaceIndicator([blocked], {}), {
    state: "needs_user",
    breathe: false,
    label: "需要处理",
  });
  assert.deepEqual(deriveWorkspaceIndicator([unread, cancel, failed], {}), {
    state: "completed",
    breathe: false,
    label: "已完成",
  });
  assert.deepEqual(deriveWorkspaceIndicator([running, unread], {}), {
    state: "running",
    breathe: true,
    label: "运行中",
  });
  assert.deepEqual(deriveWorkspaceIndicator([unread], { s_done: "t2" }), {
    state: "idle",
    breathe: false,
    label: "空闲",
  });
  assert.deepEqual(deriveWorkspaceIndicator([makeSession("s_unknown", { status: "unknown" })], {}), {
    state: "idle",
    breathe: false,
    label: "空闲",
  });

  assert.equal(sessionIndicator(blocked, {}), "needs_user");
  assert.equal(sessionIndicator(running, {}), "running");
  assert.equal(sessionIndicator(unread, {}), "completed");
  assert.equal(sessionIndicator(unread, { s_done: "t2" }), "idle");
  assert.equal(sessionIndicator(cancel, {}), "idle");
  assert.equal(sessionIndicator(makeSession("s_unknown", { status: "unknown" }), {}), "unknown");

  const alreadySeen = { s_done: "t2" };
  assert.equal(markSessionSeen(alreadySeen, unread), alreadySeen);
  assert.deepEqual(markSessionSeen({}, unread), { s_done: "t2" });
  assert.deepEqual(markSessionSeen({}, cancel), {});
  assert.deepEqual(markSessionSeen({}, running), {});
  assert.deepEqual(
    pruneSeenTurns({ s_done: "t2", s_gone: "t9" }, [unread, cancel]),
    { s_done: "t2" },
  );

  const storage = memoryStorage();
  assert.equal(loadSeenTurns(storage), null);
  saveSeenTurns(storage, { s_done: "t2" });
  assert.deepEqual(loadSeenTurns(storage), { s_done: "t2" });

  assert.deepEqual(loadResumedTurns(storage), {});
  saveResumedTurns(storage, {
    s_done: { turnId: "t2", cursor: 7 },
    s_gone: { turnId: null, cursor: 3 },
  });
  assert.deepEqual(loadResumedTurns(storage), {
    s_done: { turnId: "t2", cursor: 7 },
    s_gone: { turnId: null, cursor: 3 },
  });
  assert.deepEqual(pruneResumedTurns(loadResumedTurns(storage), [unread, cancel]), {
    s_done: { turnId: "t2", cursor: 7 },
  });
  saveResumedTurns(storage, {});
  assert.deepEqual(loadResumedTurns(storage), {});

  assert.deepEqual(
    lastTurnFromSnapshot([
      { turn_id: "t1", status: "completed" },
      { turn_id: "t2", status: "running" },
    ]),
    { turnId: "t1", status: "completed" },
  );
  assert.equal(
    lastTurnFromSnapshot([{ turn_id: "t1", status: "running" }]),
    null,
  );
});
