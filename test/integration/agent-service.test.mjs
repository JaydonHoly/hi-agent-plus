import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { AppError } from "../../dist/shared/errors.js";
import { createLogger } from "../../dist/shared/log.js";
import { AgentService } from "../../dist/service/agent-service.js";
import { HostManager } from "../../dist/service/host-manager.js";
import { SessionMetaStore } from "../../dist/service/session-meta.js";
import { startMockModelServer } from "../fixtures/mock-model-server.mjs";
import { createTempProfile } from "../fixtures/temp-profile.mjs";
import { delay, waitFor } from "../fixtures/service-process.mjs";

async function setup(t, options = {}) {
  const mock = await startMockModelServer();
  const profile = createTempProfile({ baseUrl: mock.baseUrl });
  const logger = createLogger(profile.paths.appLogFile);
  const hostManager = new HostManager(profile.paths, logger, {
    startTimeoutMs: 10_000,
    stopTimeoutMs: 3_000,
    pollMs: 50,
    probeTimeoutMs: 600,
  });
  const store = new SessionMetaStore(profile.paths, logger, profile.paths.workspaceDir);
  const service = new AgentService({
    paths: profile.paths,
    store,
    hostManager,
    logger,
    idleTimeoutMs: options.idleTimeoutMs ?? 5_000,
  });
  t.after(() => profile.cleanup());
  t.after(() => mock.close());
  t.after(async () => {
    try {
      await hostManager.stop();
    } catch {
      // Already stopped.
    }
  });
  await hostManager.start();
  return { mock, profile, logger, hostManager, store, service };
}

function lastUserContent(requestBody) {
  const messages = requestBody.messages ?? [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") {
      const content = messages[index].content;
      if (typeof content === "string") return content;
      if (Array.isArray(content)) {
        return content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("\n");
      }
      return "";
    }
  }
  return "";
}

async function waitIdle(service, id) {
  let detail;
  await waitFor(async () => {
    detail = await service.getSession(id);
    return detail.status === "idle";
  }, 5_000, 40);
  return detail;
}

test("AgentService injects working directory context and keeps clientId idempotency", async (t) => {
  const { mock, profile, service, store } = await setup(t);
  const project = path.join(profile.dir, "project");
  fs.mkdirSync(project);
  const session = service.createSession({ title: "上下文", cwd: project });
  const first = await service.submitMessage(session.id, {
    clientId: "client-1",
    text: "你好",
    attachmentIds: [],
    delivery: "steer",
  });
  const detail = await waitIdle(service, session.id);
  assert.equal(detail.snapshot.turns[0]?.status, "completed");
  assert.equal(mock.requests.length, 1);
  assert.equal(lastUserContent(mock.requests[0]), `[当前工作目录：${project}]\n你好`);

  const retry = await service.submitMessage(session.id, {
    clientId: "client-1",
    text: "你好",
    attachmentIds: [],
    delivery: "steer",
  });
  assert.equal(retry.message_id, first.message_id);
  await delay(150);
  assert.equal(mock.requests.length, 1);
  assert.equal((await waitIdle(service, session.id)).snapshot.turns.length, 1);

  await assert.rejects(
    () =>
      service.submitMessage(session.id, {
        clientId: "client-1",
        text: "不同的输入",
        attachmentIds: [],
        delivery: "steer",
      }),
    (error) => error instanceof AppError && error.code === "idempotency_conflict",
  );
  assert.ok(store.require(session.id));
});

test("AgentService cancels a slow turn and detects active turns", async (t) => {
  const { mock, service } = await setup(t);
  const session = service.createSession({ title: "慢任务" });
  await service.submitMessage(session.id, {
    clientId: "slow-1",
    text: "SLOW",
    attachmentIds: [],
    delivery: "steer",
  });
  await waitFor(async () => mock.requests.length >= 1, 5_000, 40);
  await waitFor(async () => (await service.getSession(session.id)).status === "running", 5_000, 40);
  assert.equal(await service.hasActiveTurns(), true);
  const cancel = await service.cancelSession(session.id);
  assert.ok(["running", "canceled"].includes(cancel.status));
  await waitIdle(service, session.id);
  assert.equal(await service.hasActiveTurns(), false);
  const events = await service.eventsJson(session.id, 0);
  const ended = events.events.find((event) => event.type === "turn.ended");
  assert.equal(ended?.data?.end?.status, "canceled");
});

test("AgentService delete cancels active work, removes hibo data, and keeps metadata on failure", async (t) => {
  const { mock, profile, service, store, hostManager } = await setup(t);
  const session = service.createSession({ title: "待删除" });
  await service.submitMessage(session.id, {
    clientId: "slow-delete",
    text: "SLOW",
    attachmentIds: [],
    delivery: "steer",
  });
  await waitFor(async () => mock.requests.length >= 1, 5_000, 40);
  await waitFor(async () => (await service.getSession(session.id)).status === "running", 5_000, 40);
  await service.deleteSession(session.id);
  assert.equal(store.get(session.id), null);
  assert.equal(
    fs.existsSync(path.join(profile.paths.dataDir, "sessions", `${session.id}.jsonl`)),
    false,
  );
  assert.equal(
    fs.existsSync(path.join(profile.paths.dataDir, "events", `${session.id}.jsonl`)),
    false,
  );
  await service.deleteSession(session.id);

  const keep = service.createSession({ title: "保留元数据" });
  await service.submitMessage(keep.id, {
    clientId: "keep-1",
    text: "你好",
    attachmentIds: [],
    delivery: "steer",
  });
  await waitIdle(service, keep.id);
  await hostManager.stop();
  await assert.rejects(
    () => service.deleteSession(keep.id),
    (error) => error instanceof AppError && error.code === "host_unavailable",
  );
  assert.ok(store.require(keep.id));
  const listed = await service.listSessions();
  assert.equal(listed.find((item) => item.session.id === keep.id)?.status, "unknown");
  const detail = await service.getSession(keep.id);
  assert.equal(detail.status, "unknown");
  assert.equal(detail.snapshot, null);

  await hostManager.start();
  await service.deleteSession(keep.id);
  assert.equal(store.get(keep.id), null);
});

test("delete returns busy and keeps metadata when waiting for idle times out", async (t) => {
  const { mock, service, store } = await setup(t, { idleTimeoutMs: 1 });
  const session = service.createSession({ title: "删除超时" });
  await service.submitMessage(session.id, {
    clientId: "slow-delete-timeout",
    text: "SLOW",
    attachmentIds: [],
    delivery: "steer",
  });
  await waitFor(async () => mock.requests.length >= 1, 5_000, 40);
  await waitFor(async () => (await service.getSession(session.id)).status === "running", 5_000, 40);
  await assert.rejects(
    () => service.deleteSession(session.id),
    (error) => error instanceof AppError && error.code === "busy",
  );
  assert.ok(store.require(session.id));
  await service.cancelSession(session.id);
  await waitIdle(service, session.id);
  await service.deleteSession(session.id);
  assert.equal(store.get(session.id), null);
});

test("event streams end cleanly when the host generation restarts", async (t) => {
  const { service, hostManager } = await setup(t);
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  t.after(() => process.off("unhandledRejection", onUnhandled));

  const session = service.createSession({ title: "流生命周期" });
  await service.submitMessage(session.id, {
    clientId: "stream-1",
    text: "你好",
    attachmentIds: [],
    delivery: "steer",
  });
  const detail = await waitIdle(service, session.id);
  const late = await service.eventsJson(session.id, detail.snapshot.next_seq);
  const after = Number.parseInt(late.nextCursor, 10);
  const controller = new AbortController();
  const stream = await service.openEventStream(session.id, {
    after: Number.isFinite(after) ? after : detail.snapshot.next_seq,
    signal: controller.signal,
  });
  const received = [];
  const consuming = (async () => {
    let count = 0;
    for await (const event of stream) {
      received.push({ type: event.type, cursor: event.cursor });
      count += 1;
    }
    return count;
  })();
  await delay(120);
  await hostManager.restart();
  const count = await Promise.race([
    consuming,
    delay(3_000).then(() => {
      throw new Error("event stream did not end after host restart");
    }),
  ]);
  assert.equal(count, 0, JSON.stringify(received));
  await delay(100);
  assert.deepEqual(unhandled, []);
  assert.equal((await service.getSession(session.id)).status, "idle");
});
