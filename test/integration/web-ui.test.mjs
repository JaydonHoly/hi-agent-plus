import assert from "node:assert/strict";
import test from "node:test";
import {
  attachmentIconName,
  attachmentLabel,
  attachmentView,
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
import {
  applyTranscriptEvent,
  clearStreamingState,
  createTranscript,
  getLastBlockedTurn,
  getTurnBlockedInfo,
  getTurnBlocks,
  getTurnTexts,
  markBlockedTurnRunning,
} from "../../web/src/core/transcript.ts";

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

function completed(turnId, endedAt = T0) {
  return { turnId, status: "completed", endedAt };
}

function event(type, data = {}, options = {}) {
  return {
    v: 1,
    type,
    ts: options.ts ?? T0,
    cursor: options.cursor ?? null,
    turn_id: options.turnId ?? data.turn_id ?? null,
    data,
  };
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

  assert.equal(attachmentLabel("notes.txt"), "notes.txt");
  assert.equal(attachmentLabel({ name: "notes.txt" }), "notes.txt");
  assert.equal(attachmentLabel({ attachment_id: "att_1" }), "att_1");
  assert.equal(attachmentLabel({ type: "image", media_type: "image/png", data: "..." }), "图片（image/png）");
  assert.equal(attachmentLabel({ type: "audio", media_type: "audio/wav" }), "音频（audio/wav）");
  assert.equal(attachmentLabel({ type: "image" }), "图片");
  assert.equal(attachmentLabel({ type: "file", media_type: "text/plain" }), "文件（text/plain）");
  assert.equal(attachmentLabel({ type: "unsupported" }), "附件（unsupported）");
  assert.equal(attachmentLabel(null), null);

  assert.deepEqual(
    attachmentView({ name: "photo.png", kind: "image", artifact: "D:\\att\\photo.png" }),
    { name: "photo.png", artifact: "D:\\att\\photo.png", kind: "image" },
  );
  assert.deepEqual(
    attachmentView({ name: "notes.txt", type: "file", artifact: "D:\\att\\notes.txt" }),
    { name: "notes.txt", artifact: "D:\\att\\notes.txt", kind: "doc" },
  );
  assert.equal(attachmentView({ name: "main.ts" })?.kind, "code");
  assert.equal(attachmentView({ name: "data.csv" })?.kind, "sheet");
  assert.equal(attachmentView({ name: "bundle.zip" })?.kind, "archive");
  assert.equal(attachmentView({ name: "unknown.bin" })?.kind, "file");
  assert.equal(attachmentIconName("image"), "image");
  assert.equal(attachmentIconName("archive"), "fileArchive");
  assert.equal(attachmentIconName("file"), "file");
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
  const cancel = makeSession("s_cancel", { lastTurn: { turnId: "t3", status: "canceled", endedAt: T0 } });
  const failed = makeSession("s_fail", { lastTurn: { turnId: "t4", status: "failed", endedAt: T0 } });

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
      { turn_id: "t1", status: "completed", ended_at: T0 },
      { turn_id: "t2", status: "running", ended_at: null },
    ]),
    { turnId: "t1", status: "completed", endedAt: T0 },
  );
  assert.equal(
    lastTurnFromSnapshot([{ turn_id: "t1", status: "running", ended_at: null }]),
    null,
  );
});

test("transcript projection groups turns, tools, streaming text, and terminal states", () => {
  const transcript = createTranscript();
  const userText = "[当前工作目录：D:\\work\\app]\nREAD_FILE: hello.txt";
  const events = [
    event("message.accepted", { message_id: "m1", text: userText, attachments: [] }, { cursor: "1" }),
    event("turn.started", { turn_id: "t1", trigger_message_id: "m1" }, { cursor: "2" }),
    event("model.committed", { turn_id: "t1", step: 0, text: "", tool_calls: [] }, { cursor: "3" }),
    event(
      "tool.call",
      { turn_id: "t1", call_id: "c1", name: "read_file", args: { path: "hello.txt" }, step: 0 },
      { cursor: "4" },
    ),
    event(
      "tool.result",
      { turn_id: "t1", call_id: "c1", ok: true, code: "ok", preview: "{\"content\":\"hi\"}", step: 0 },
      { cursor: "5" },
    ),
    event("model.committed", { turn_id: "t1", step: 1, text: "文件内容：hi" }, { cursor: "6" }),
    event(
      "turn.ended",
      { turn_id: "t1", end: { status: "completed", reason: null, text: "文件内容：hi" } },
      { cursor: "7" },
    ),
    event("message.accepted", { message_id: "m1", text: userText, attachments: [] }, { cursor: "8" }),
  ];
  for (const item of events) applyTranscriptEvent(transcript, item);

  assert.equal(transcript.entries.length, 2);
  const [user, turn] = transcript.entries;
  assert.equal(user.kind, "user");
  assert.equal(user.text, "READ_FILE: hello.txt");
  assert.equal(turn.kind, "turn");
  assert.equal(turn.triggerMessageId, "m1");
  assert.equal(turn.status, "completed");
  assert.equal(turn.tools.length, 1);
  assert.equal(turn.tools[0].name, "read_file");
  assert.equal(turn.tools[0].state, "ok");
  assert.equal(turn.tools[0].preview, "{\"content\":\"hi\"}");
  assert.deepEqual(getTurnTexts(turn), { texts: ["文件内容：hi"], streaming: false });
  assert.equal(getTurnBlockedInfo(transcript), null);
  assert.deepEqual(
    getTurnBlocks(turn).map((block) => block.kind),
    ["tools", "text"],
  );
});

test("turn blocks keep text and tool calls in model output order", () => {
  const transcript = createTranscript();
  const events = [
    event("message.accepted", { message_id: "m1", text: "检查", attachments: [] }, { cursor: "1" }),
    event("turn.started", { turn_id: "t1", trigger_message_id: "m1" }, { cursor: "2" }),
    event("model.committed", { turn_id: "t1", step: 0, text: "先检查文件" }, { cursor: "3" }),
    event(
      "tool.call",
      { turn_id: "t1", call_id: "c1", name: "read_file", args: { path: "a.txt" }, step: 0 },
      { cursor: "4" },
    ),
    event(
      "tool.result",
      { turn_id: "t1", call_id: "c1", ok: true, code: "ok", preview: "content", step: 0 },
      { cursor: "5" },
    ),
    event("model.committed", { turn_id: "t1", step: 1, text: "检查完成" }, { cursor: "6" }),
    event(
      "turn.ended",
      { turn_id: "t1", end: { status: "completed", text: "检查完成" } },
      { cursor: "7" },
    ),
  ];
  for (const item of events) applyTranscriptEvent(transcript, item);
  const turn = transcript.entries[1];
  const blocks = getTurnBlocks(turn);
  assert.deepEqual(
    blocks.map((block) =>
      block.kind === "text" ? `text:${block.text}` : `tools:${block.tools.length}`,
    ),
    ["text:先检查文件", "tools:1", "text:检查完成"],
  );
});

test("transcript projection handles streaming, retry attempts, blocks, and failures", () => {
  const streaming = createTranscript();
  applyTranscriptEvent(streaming, event("message.accepted", { message_id: "m1", text: "你好" }));
  applyTranscriptEvent(streaming, event("turn.started", { turn_id: "t1", trigger_message_id: "m1" }));
  applyTranscriptEvent(streaming, event("model.delta", { turn_id: "t1", step: 1, attempt: 1, text: "你" }));
  applyTranscriptEvent(streaming, event("model.delta", { turn_id: "t1", step: 1, attempt: 1, text: "好" }));
  let turn = streaming.entries[1];
  assert.deepEqual(getTurnTexts(turn), { texts: ["你好"], streaming: true });
  applyTranscriptEvent(streaming, event("model.delta", { turn_id: "t1", step: 1, attempt: 2, text: "重试" }));
  assert.deepEqual(getTurnTexts(turn), { texts: ["重试"], streaming: true });
  applyTranscriptEvent(streaming, event("model.committed", { turn_id: "t1", step: 1, text: "重试成功" }));
  assert.deepEqual(getTurnTexts(turn), { texts: ["重试成功"], streaming: false });
  applyTranscriptEvent(streaming, event("turn.ended", { turn_id: "t1", end: { status: "completed", text: "重试成功" } }));
  applyTranscriptEvent(streaming, event("model.delta", { turn_id: "t1", step: 1, attempt: 3, text: "迟到" }));
  assert.deepEqual(getTurnTexts(turn), { texts: ["重试成功"], streaming: false });

  const reconnect = createTranscript();
  applyTranscriptEvent(reconnect, event("turn.started", { turn_id: "r1" }));
  applyTranscriptEvent(reconnect, event("model.delta", { turn_id: "r1", step: 0, attempt: 1, text: "旧片段" }));
  assert.deepEqual(getTurnTexts(reconnect.entries[0]), { texts: ["旧片段"], streaming: true });
  clearStreamingState(reconnect);
  assert.deepEqual(getTurnTexts(reconnect.entries[0]), { texts: [], streaming: false });
  applyTranscriptEvent(reconnect, event("model.delta", { turn_id: "r1", step: 0, attempt: 1, text: "新片段" }));
  assert.deepEqual(getTurnTexts(reconnect.entries[0]), { texts: ["新片段"], streaming: true });
  applyTranscriptEvent(reconnect, event("model.committed", { turn_id: "r1", step: 0, text: "新片段完整" }));
  assert.deepEqual(getTurnTexts(reconnect.entries[0]), { texts: ["新片段完整"], streaming: false });

  const blocked = createTranscript();
  applyTranscriptEvent(blocked, event("message.accepted", { message_id: "m2", text: "BLOCK_ONCE" }));
  applyTranscriptEvent(blocked, event("turn.started", { turn_id: "t2", trigger_message_id: "m2" }));
  applyTranscriptEvent(
    blocked,
    event("turn.blocked", {
      turn_id: "t2",
      code: "rate_limited",
      message: "稍后重试",
      retryable: true,
    }),
  );
  const blockedTurn = blocked.entries[1];
  assert.equal(blockedTurn.status, "blocked");
  assert.deepEqual(getTurnBlockedInfo(blocked), {
    code: "rate_limited",
    message: "稍后重试",
    retryable: true,
  });
  assert.equal(markBlockedTurnRunning(blocked), blockedTurn);
  assert.equal(blockedTurn.status, "running");
  assert.equal(blockedTurn.blocked, null);
  assert.equal(getTurnBlockedInfo(blocked), null);
  assert.equal(getLastBlockedTurn(blocked), null);
  applyTranscriptEvent(
    blocked,
    event("turn.blocked", {
      turn_id: "t2",
      code: "rate_limited",
      message: "再次阻塞",
      retryable: true,
    }),
  );
  applyTranscriptEvent(blocked, event("model.delta", { turn_id: "t2", step: 0, attempt: 1, text: "恢复" }));
  assert.equal(blockedTurn.status, "running");
  assert.equal(blockedTurn.blocked, null);
  assert.deepEqual(getTurnBlockedInfo(blocked), null);
  assert.deepEqual(getTurnTexts(blockedTurn), { texts: ["恢复"], streaming: true });
  applyTranscriptEvent(
    blocked,
    event("turn.ended", { turn_id: "t2", end: { status: "canceled", reason: "canceled", text: "" } }),
  );
  assert.equal(blockedTurn.status, "canceled");
  assert.equal(getTurnBlockedInfo(blocked), null);
  assert.deepEqual(getTurnTexts(blockedTurn), { texts: [], streaming: false });

  const failed = createTranscript();
  applyTranscriptEvent(failed, event("turn.started", { turn_id: "t3" }));
  applyTranscriptEvent(
    failed,
    event("turn.ended", {
      turn_id: "t3",
      end: { status: "failed", code: "auth", message: "bad key", text: "Turn failed: bad key" },
    }),
  );
  assert.equal(failed.entries[0].status, "failed");
  assert.equal(failed.entries[0].end.code, "auth");
  assert.equal(failed.entries[0].end.message, "bad key");
  assert.equal(failed.entries[0].end.reason, null);
  assert.deepEqual(getTurnTexts(failed.entries[0]), {
    texts: ["Turn failed: bad key"],
    streaming: false,
  });

  const fallback = createTranscript();
  applyTranscriptEvent(fallback, event("turn.started", { turn_id: "t4" }));
  applyTranscriptEvent(
    fallback,
    event("turn.ended", { turn_id: "t4", end: { status: "completed", text: "最终文本" } }),
  );
  assert.deepEqual(getTurnTexts(fallback.entries[0]), { texts: ["最终文本"], streaming: false });
});
