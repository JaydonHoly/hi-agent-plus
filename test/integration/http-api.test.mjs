import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { readSseEvents } from "../../dist/shared/sse.js";
import { startMockModelServer } from "../fixtures/mock-model-server.mjs";
import { createTempProfile } from "../fixtures/temp-profile.mjs";
import {
  apiRequest,
  delay,
  forceCleanupRuntime,
  readJson,
  startServiceChild,
  waitFor,
} from "../fixtures/service-process.mjs";

let mock;
let profile;
let service;
let baseUrl;
let token;

test.before(async () => {
  mock = await startMockModelServer();
  profile = createTempProfile({ baseUrl: mock.baseUrl });
  service = await startServiceChild(profile.home);
  baseUrl = service.ready.baseUrl;
  token = service.ready.discovery.token;
});

test.after(async () => {
  try {
    if (service) await service.stop();
  } catch {
    // Best effort cleanup.
  }
  await forceCleanupRuntime(profile.home);
  await mock.close();
  try {
    profile.cleanup();
  } catch {
    // Best effort cleanup.
  }
});

async function createSession(body = { title: "测试", cwd: profile.paths.workspaceDir }) {
  const created = await apiRequest(baseUrl, token, "POST", "/v1/sessions", body);
  assert.equal(created.status, 201);
  return created.body.session;
}

async function waitIdle(id) {
  let last;
  await waitFor(async () => {
    last = await apiRequest(baseUrl, token, "GET", `/v1/sessions/${id}`);
    return last.status === 200 && last.body.status === "idle" && last.body.snapshot.turns.length > 0;
  }, 5_000, 50);
  return last.body;
}

test("health is public and /v1 requires the service bearer token", async () => {
  const health = await fetch(`${baseUrl}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok", version: "0.1.0", protocol: 1 });

  const noAuth = await fetch(`${baseUrl}/v1/info`);
  assert.equal(noAuth.status, 401);
  assert.equal((await noAuth.json()).error.code, "unauthorized");

  const wrongAuth = await apiRequest(baseUrl, "wrong-token", "GET", "/v1/info");
  assert.equal(wrongAuth.status, 401);

  const info = await apiRequest(baseUrl, token, "GET", "/v1/info");
  assert.equal(info.status, 200);
  assert.equal(info.body.home, profile.home);
  assert.equal(info.body.defaultWorkspace, profile.paths.workspaceDir);
  assert.equal(info.body.host.status, "running");
  assert.equal(info.body.host.model, "default");
  assert.doesNotMatch(JSON.stringify(info.body), /test-key|api_key/);

  const laterNoAuth = await fetch(`${baseUrl}/health`, { method: "POST" });
  assert.equal(laterNoAuth.status, 401);
  const later = await fetch(`${baseUrl}/health`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(later.status, 405);
  const missing = await apiRequest(baseUrl, token, "GET", "/v1/unknown");
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, "not_found");
  const unknownQuery = await apiRequest(baseUrl, token, "GET", "/v1/sessions?limit=10");
  assert.equal(unknownQuery.status, 400);
  assert.equal(unknownQuery.body.error.code, "invalid_request");
});

test("web UI serves injected boot config and built assets without auth", async () => {
  const page = await fetch(`${baseUrl}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /^text\/html/);
  assert.equal(page.headers.get("cache-control"), "no-store");
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");
  const html = await page.text();
  assert.equal(html.includes("__HIPS_BOOT_JSON__"), false);
  const bootMatch = /window\.__HIPS_BOOT__ = (\{.*?\});/.exec(html);
  assert.ok(bootMatch, "index must embed the boot script");
  assert.deepEqual(JSON.parse(bootMatch[1]), { token, version: "0.1.0", protocol: 1 });

  const jsPath = /src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1];
  const cssPath = /href="(\/assets\/[^"]+\.css)"/.exec(html)?.[1];
  assert.ok(jsPath, "index must reference the built JS bundle");
  assert.ok(cssPath, "index must reference the built CSS bundle");
  const js = await fetch(`${baseUrl}${jsPath}`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get("content-type"), /^text\/javascript/);
  assert.ok((await js.text()).length > 1000);
  const css = await fetch(`${baseUrl}${cssPath}`);
  assert.equal(css.status, 200);
  assert.match(css.headers.get("content-type"), /^text\/css/);
  const icon = await fetch(`${baseUrl}/hibo-icon.png`);
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get("content-type"), "image/png");
  assert.ok((await icon.arrayBuffer()).byteLength > 1000);
  const indexAlias = await fetch(`${baseUrl}/index.html`);
  assert.equal(indexAlias.status, 200);
  assert.equal((await indexAlias.text()).includes("__HIPS_BOOT_JSON__"), false);

  const missingAsset = await fetch(`${baseUrl}/assets/missing.js`);
  assert.equal(missingAsset.status, 404);
  assert.equal((await missingAsset.json()).error.code, "not_found");
  const badQuery = await fetch(`${baseUrl}/?v=1`);
  assert.equal(badQuery.status, 400);
  assert.equal((await badQuery.json()).error.code, "invalid_request");
  const traversal = await fetch(`${baseUrl}/assets/%2e%2e%2findex.html`);
  assert.equal(traversal.status, 400);
  assert.equal((await traversal.json()).error.code, "invalid_request");

  const postNoAuth = await fetch(`${baseUrl}/`, { method: "POST" });
  assert.equal(postNoAuth.status, 401);
  const postAuth = await fetch(`${baseUrl}/`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(postAuth.status, 405);
  assert.equal((await postAuth.json()).error.code, "method_not_allowed");
});

test("sessions support validated create, detail, list, rename and idempotent delete", async () => {
  const customDir = path.join(profile.dir, "custom");
  fs.mkdirSync(customDir);
  const created = await apiRequest(baseUrl, token, "POST", "/v1/sessions", {
    title: "我的会话",
    cwd: customDir,
  });
  assert.equal(created.status, 201);
  const session = created.body.session;
  assert.equal(session.title, "我的会话");
  assert.equal(session.workingDirectory, customDir);
  const metaFile = path.join(profile.paths.sessionMetaDir, `${session.id}.json`);
  assert.equal(fs.existsSync(metaFile), true);

  const defaulted = await apiRequest(baseUrl, token, "POST", "/v1/sessions");
  assert.equal(defaulted.status, 201);
  assert.equal(defaulted.body.session.title, "新会话");
  assert.equal(defaulted.body.session.workingDirectory, profile.paths.workspaceDir);

  assert.equal((await apiRequest(baseUrl, token, "POST", "/v1/sessions", { cwd: path.join(profile.dir, "missing") })).status, 400);
  assert.equal((await apiRequest(baseUrl, token, "POST", "/v1/sessions", { cwd: "   " })).status, 400);
  assert.equal((await apiRequest(baseUrl, token, "POST", "/v1/sessions", { unknown: true })).status, 400);

  const detail = await apiRequest(baseUrl, token, "GET", `/v1/sessions/${session.id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.status, "idle");
  assert.equal(detail.body.snapshot.session_id, session.id);

  const list = await apiRequest(baseUrl, token, "GET", "/v1/sessions");
  assert.equal(list.status, 200);
  const listedSession = list.body.sessions.find((item) => item.session.id === session.id);
  assert.ok(listedSession);
  assert.equal(listedSession.lastTurn, null);

  const renamed = await apiRequest(baseUrl, token, "PATCH", `/v1/sessions/${session.id}`, {
    title: " 新标题 ",
  });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.session.title, "新标题");
  assert.equal(
    (await apiRequest(baseUrl, token, "PATCH", `/v1/sessions/${session.id}`, { title: "  " })).status,
    400,
  );
  assert.equal(
    (await apiRequest(baseUrl, token, "PATCH", `/v1/sessions/${session.id}`, { other: 1 })).status,
    400,
  );
  assert.equal((await apiRequest(baseUrl, token, "GET", "/v1/sessions/s_missing")).status, 404);
  assert.equal((await apiRequest(baseUrl, token, "GET", "/v1/sessions/bad%20id")).status, 400);
  assert.equal((await apiRequest(baseUrl, token, "PUT", `/v1/sessions/${session.id}`, {})).status, 405);
  const badTitle = "x".repeat(201);
  assert.equal(
    (await apiRequest(baseUrl, token, "PATCH", "/v1/sessions/s_missing", { title: badTitle })).status,
    400,
  );
  assert.equal(
    (await apiRequest(baseUrl, token, "PATCH", `/v1/sessions/${session.id}`, { title: badTitle })).status,
    400,
  );

  const removed = await apiRequest(baseUrl, token, "DELETE", `/v1/sessions/${session.id}`);
  assert.equal(removed.status, 204);
  assert.equal(fs.existsSync(metaFile), false);
  assert.equal((await apiRequest(baseUrl, token, "DELETE", `/v1/sessions/${session.id}`)).status, 204);
  assert.equal((await apiRequest(baseUrl, token, "GET", `/v1/sessions/${session.id}`)).status, 404);
  await apiRequest(baseUrl, token, "DELETE", `/v1/sessions/${defaulted.body.session.id}`);
});

test("messages validate input, upload attachments, replay JSON events, and stream SSE", async () => {
  const session = await createSession({ title: "消息测试" });
  const invalidBodies = [
    {},
    { clientId: "c1", text: "  " },
    { clientId: "c1", text: "hi", delivery: "unknown" },
    { clientId: "c1", text: "hi", attachmentIds: [""] },
    { clientId: "c1", text: "hi", extra: true },
  ];
  for (const body of invalidBodies) {
    const response = await apiRequest(baseUrl, token, "POST", `/v1/sessions/${session.id}/messages`, body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal(response.body.error.code, "invalid_request");
  }

  const upload = await fetch(`${baseUrl}/v1/attachments`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "text/plain",
      "X-File-Name": "notes.txt",
    },
    body: "attachment-body",
  });
  assert.equal(upload.status, 201);
  const attachment = await upload.json();
  assert.equal(attachment.name, "notes.txt");
  assert.equal(attachment.media_type, "text/plain");
  assert.equal(attachment.size, "attachment-body".length);

  const encodedUpload = await fetch(`${baseUrl}/v1/attachments`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "text/plain; charset=utf-8",
      "X-File-Name": encodeURIComponent("notes 1.txt"),
      "X-File-Name-Encoding": "uri-component",
    },
    body: "encoded attachment",
  });
  assert.equal(encodedUpload.status, 201);
  assert.equal((await encodedUpload.json()).name, "notes 1.txt");
  const literalUpload = await fetch(`${baseUrl}/v1/attachments`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "text/plain",
      "X-File-Name": "a%20b.txt",
    },
    body: "literal",
  });
  assert.equal(literalUpload.status, 201);
  assert.equal((await literalUpload.json()).name, "a%20b.txt");

  const emptyUpload = await fetch(`${baseUrl}/v1/attachments`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: "",
  });
  assert.equal(emptyUpload.status, 400);
  const noAuthUpload = await fetch(`${baseUrl}/v1/attachments`, { method: "POST", body: "x" });
  assert.equal(noAuthUpload.status, 401);

  const sseController = new AbortController();
  const sseResponse = await fetch(`${baseUrl}/v1/sessions/${session.id}/events?after=0`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "text/event-stream" },
    signal: sseController.signal,
  });
  assert.equal(sseResponse.status, 200);
  assert.match(sseResponse.headers.get("content-type"), /text\/event-stream/);
  const streamed = [];
  const consuming = (async () => {
    for await (const event of readSseEvents(sseResponse.body)) {
      streamed.push(event);
      if (event.type === "turn.ended") {
        sseController.abort();
        break;
      }
    }
  })();

  const submitted = await apiRequest(baseUrl, token, "POST", `/v1/sessions/${session.id}/messages`, {
    clientId: "attach-1",
    text: "",
    attachmentIds: [attachment.attachment_id],
    delivery: "steer",
  });
  assert.equal(submitted.status, 202);
  assert.equal(typeof submitted.body.message_id, "string");
  await consuming;
  assert.ok(streamed.some((event) => event.type === "message.accepted"));
  assert.ok(streamed.some((event) => event.type === "model.delta"));
  assert.equal(streamed.at(-1).type, "turn.ended");
  assert.equal(streamed.at(-1).data.end.status, "completed");

  const ok = await apiRequest(baseUrl, token, "POST", `/v1/sessions/${session.id}/messages`, {
    clientId: "attach-2",
    text: "你好",
    delivery: "steer",
  });
  assert.equal(ok.status, 202);
  await waitIdle(session.id);
  const completedList = await apiRequest(baseUrl, token, "GET", "/v1/sessions");
  const completedSummary = completedList.body.sessions.find(
    (item) => item.session.id === session.id,
  );
  assert.equal(completedSummary.lastTurn.status, "completed");
  assert.equal(typeof completedSummary.lastTurn.turnId, "string");
  assert.equal(typeof completedSummary.lastTurn.endedAt, "string");

  const slowSubmitted = await apiRequest(baseUrl, token, "POST", `/v1/sessions/${session.id}/messages`, {
    clientId: "attach-slow-3",
    text: "SLOW",
    delivery: "steer",
  });
  assert.equal(slowSubmitted.status, 202);
  await waitFor(async () => {
    const detail = await apiRequest(baseUrl, token, "GET", `/v1/sessions/${session.id}`);
    return detail.body.status === "running";
  }, 5_000, 50);
  const runningList = await apiRequest(baseUrl, token, "GET", "/v1/sessions");
  const runningSummary = runningList.body.sessions.find((item) => item.session.id === session.id);
  assert.equal(runningSummary.status, "running");
  assert.equal(runningSummary.lastTurn.turnId, completedSummary.lastTurn.turnId);
  assert.equal(runningSummary.lastTurn.status, "completed");
  assert.equal(
    (await apiRequest(baseUrl, token, "POST", `/v1/sessions/${session.id}/cancel`, {})).status,
    202,
  );
  await waitFor(async () => {
    const detail = await apiRequest(baseUrl, token, "GET", `/v1/sessions/${session.id}`);
    return detail.body.status === "idle";
  }, 5_000, 50);

  const replay = await apiRequest(baseUrl, token, "GET", `/v1/sessions/${session.id}/events?after=0`);
  assert.equal(replay.status, 200);
  assert.equal(typeof replay.body.nextCursor, "string");
  assert.ok(replay.body.events.some((event) => event.type === "turn.ended"));
  assert.equal(
    (await apiRequest(baseUrl, token, "GET", `/v1/sessions/${session.id}/events?after=bad`)).status,
    400,
  );
  assert.equal(
    (await apiRequest(baseUrl, token, "GET", `/v1/sessions/${session.id}/events?after=0&turnid=t_x`))
      .status,
    400,
  );
  const firstPage = await apiRequest(
    baseUrl,
    token,
    "GET",
    `/v1/sessions/${session.id}/events?after=0`,
  );
  const lastCursor = Number(firstPage.body.events.at(-1).cursor);
  const tail = await apiRequest(
    baseUrl,
    token,
    "GET",
    `/v1/sessions/${session.id}/events?after=${lastCursor}`,
  );
  assert.deepEqual(tail.body.events, []);

  const resumed = await apiRequest(baseUrl, token, "POST", `/v1/sessions/${session.id}/resume`, {});
  assert.equal(resumed.status, 202);
  assert.equal(resumed.body.sessionId, session.id);
  await apiRequest(baseUrl, token, "DELETE", `/v1/sessions/${session.id}`);
});

function rawOversizedPost(baseUrl, route, headers, declaredLength) {
  const url = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: route,
        method: "POST",
        headers: {
          ...headers,
          "Content-Length": String(declaredLength),
          Connection: "close",
        },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          text += chunk;
        });
        res.on("end", () => {
          req.destroy();
          resolve({ status: res.statusCode, body: text ? JSON.parse(text) : null });
        });
      },
    );
    req.on("error", (error) => {
      if (!req.destroyed) reject(error);
    });
    req.flushHeaders();
  });
}

test("request body limits return 413 payload_too_large", async () => {
  const tooLargeJson = await fetch(`${baseUrl}/v1/sessions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ title: "x".repeat(1024 * 1024 + 10) }),
  });
  assert.equal(tooLargeJson.status, 413);
  assert.equal((await tooLargeJson.json()).error.code, "payload_too_large");

  const tooLargeAttachment = await rawOversizedPost(
    baseUrl,
    "/v1/attachments",
    { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream" },
    32 * 1024 * 1024 + 1,
  );
  assert.equal(tooLargeAttachment.status, 413);
  assert.equal(tooLargeAttachment.body.error.code, "payload_too_large");
});

test("host restart rejects busy sessions and succeeds once idle", async () => {
  const session = await createSession({ title: "重启测试" });
  await apiRequest(baseUrl, token, "POST", `/v1/sessions/${session.id}/messages`, {
    clientId: "restart-slow",
    text: "SLOW",
    delivery: "steer",
  });
  await waitFor(async () => mock.requests.length >= 1 && (await apiRequest(baseUrl, token, "GET", `/v1/sessions/${session.id}`)).body.status === "running", 5_000, 50);
  const before = readJson(profile.paths.hiboApiFile);
  const busy = await apiRequest(baseUrl, token, "POST", "/v1/host/restart", {});
  assert.equal(busy.status, 409);
  assert.equal(busy.body.error.code, "busy");

  await apiRequest(baseUrl, token, "POST", `/v1/sessions/${session.id}/cancel`, {});
  await waitFor(async () => (await apiRequest(baseUrl, token, "GET", `/v1/sessions/${session.id}`)).body.status === "idle", 5_000, 50);
  await delay(100);
  const restarted = await apiRequest(baseUrl, token, "POST", "/v1/host/restart", {});
  assert.equal(restarted.status, 200);
  assert.equal(restarted.body.host.status, "running");
  const after = readJson(profile.paths.hiboApiFile);
  assert.notEqual(after.pid, before.pid);

  const events = await apiRequest(baseUrl, token, "GET", `/v1/sessions/${session.id}/events?after=0`);
  const ended = events.body.events.find((event) => event.type === "turn.ended");
  assert.equal(ended.data.end.status, "canceled");
  const canceledList = await apiRequest(baseUrl, token, "GET", "/v1/sessions");
  const canceledSummary = canceledList.body.sessions.find(
    (item) => item.session.id === session.id,
  );
  assert.equal(canceledSummary.lastTurn.status, "canceled");
  assert.equal(canceledSummary.lastTurn.turnId, ended.data.turn_id ?? ended.turn_id);
  await apiRequest(baseUrl, token, "DELETE", `/v1/sessions/${session.id}`);
});

test("blocked turns expose blocked status, reject restart, and resume", async () => {
  const session = await createSession({ title: "阻塞测试" });
  const submitted = await apiRequest(baseUrl, token, "POST", `/v1/sessions/${session.id}/messages`, {
    clientId: "blocked-1",
    text: "BLOCK_ONCE 恢复",
  });
  assert.equal(submitted.status, 202);
  await waitFor(async () => {
    const detail = await apiRequest(baseUrl, token, "GET", `/v1/sessions/${session.id}`);
    return detail.body.status === "blocked" && detail.body.snapshot?.blocked !== null;
  }, 10_000, 50);
  const detail = await apiRequest(baseUrl, token, "GET", `/v1/sessions/${session.id}`);
  assert.equal(detail.body.status, "blocked");
  assert.equal(detail.body.snapshot.blocked.retryable, true);
  assert.ok(detail.body.snapshot.active_turn);

  const list = await apiRequest(baseUrl, token, "GET", "/v1/sessions");
  assert.equal(
    list.body.sessions.find((item) => item.session.id === session.id)?.status,
    "blocked",
  );
  const events = await apiRequest(baseUrl, token, "GET", `/v1/sessions/${session.id}/events?after=0`);
  assert.ok(events.body.events.some((event) => event.type === "turn.blocked"));

  const blockedRestart = await apiRequest(baseUrl, token, "POST", "/v1/host/restart", {});
  assert.equal(blockedRestart.status, 409);
  assert.equal(blockedRestart.body.error.code, "busy");

  const resumed = await apiRequest(baseUrl, token, "POST", `/v1/sessions/${session.id}/resume`, {});
  assert.equal(resumed.status, 202);
  assert.equal(resumed.body.accepted, true);
  await waitFor(async () => {
    const next = await apiRequest(baseUrl, token, "GET", `/v1/sessions/${session.id}`);
    return next.body.status === "idle" && next.body.snapshot.turns.at(-1)?.status === "completed";
  }, 10_000, 50);
  const finalDetail = await apiRequest(baseUrl, token, "GET", `/v1/sessions/${session.id}`);
  assert.equal(finalDetail.body.snapshot.turns.at(-1).final_text, "恢复成功");
  const resumedList = await apiRequest(baseUrl, token, "GET", "/v1/sessions");
  const resumedSummary = resumedList.body.sessions.find((item) => item.session.id === session.id);
  assert.equal(resumedSummary.lastTurn.status, "completed");
  const finalEvents = await apiRequest(baseUrl, token, "GET", `/v1/sessions/${session.id}/events?after=0`);
  assert.ok(finalEvents.body.events.some((event) => event.type === "turn.blocked"));
  assert.ok(finalEvents.body.events.some((event) => event.type === "turn.ended"));
  await apiRequest(baseUrl, token, "DELETE", `/v1/sessions/${session.id}`);
});

test("host unavailability maps to 503 host_unavailable and restart recovers", async () => {
  const session = await createSession({ title: "Host 恢复测试" });
  const discovery = readJson(profile.paths.hiboApiFile);
  process.kill(discovery.pid, "SIGTERM");
  await waitFor(async () => {
    const info = await apiRequest(baseUrl, token, "GET", "/v1/info");
    return info.status === 200 && info.body.host.status === "unavailable";
  }, 5_000, 50);

  const detail = await apiRequest(baseUrl, token, "GET", `/v1/sessions/${session.id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.status, "unknown");
  assert.equal(detail.body.snapshot, null);
  const unavailableList = await apiRequest(baseUrl, token, "GET", "/v1/sessions");
  const unavailableSummary = unavailableList.body.sessions.find(
    (item) => item.session.id === session.id,
  );
  assert.equal(unavailableSummary.status, "unknown");
  assert.equal(unavailableSummary.lastTurn, null);

  const submit = await apiRequest(baseUrl, token, "POST", `/v1/sessions/${session.id}/messages`, {
    clientId: "down-1",
    text: "你好",
  });
  assert.equal(submit.status, 503);
  assert.equal(submit.body.error.code, "host_unavailable");
  assert.equal(submit.body.error.retryable, true);

  const restarted = await apiRequest(baseUrl, token, "POST", "/v1/host/restart", {});
  assert.equal(restarted.status, 200);
  assert.equal(restarted.body.host.status, "running");
  const recovered = await apiRequest(baseUrl, token, "GET", `/v1/sessions/${session.id}`);
  assert.equal(recovered.body.status, "idle");
  await apiRequest(baseUrl, token, "DELETE", `/v1/sessions/${session.id}`);
});

test("workspaces, directory browsing, session archive, and cascade delete", async () => {
  const initial = await apiRequest(baseUrl, token, "GET", "/v1/workspaces");
  assert.equal(initial.status, 200);
  const defaultWorkspace = initial.body.workspaces.find((item) => item.id === "default");
  assert.ok(defaultWorkspace);
  assert.equal(defaultWorkspace.name, "默认目录");
  assert.equal(defaultWorkspace.path, profile.paths.workspaceDir);

  const projectDir = path.join(profile.dir, "workspace-project");
  const movedDir = path.join(profile.dir, "workspace-moved");
  fs.mkdirSync(projectDir);
  fs.mkdirSync(movedDir);
  fs.writeFileSync(path.join(profile.dir, "workspace-file.txt"), "x");

  const badCreate = await apiRequest(baseUrl, token, "POST", "/v1/workspaces", {
    path: path.join(profile.dir, "missing-dir"),
  });
  assert.equal(badCreate.status, 400);
  const missingPath = await apiRequest(baseUrl, token, "POST", "/v1/workspaces", { name: "x" });
  assert.equal(missingPath.status, 400);

  const created = await apiRequest(baseUrl, token, "POST", "/v1/workspaces", {
    path: projectDir,
    name: "项目",
  });
  assert.equal(created.status, 201);
  const workspace = created.body.workspace;
  assert.match(workspace.id, /^w_[0-9a-f]{32}$/);
  assert.equal(workspace.name, "项目");

  const duplicate = await apiRequest(baseUrl, token, "POST", "/v1/workspaces", {
    path: projectDir,
  });
  assert.equal(duplicate.status, 400);

  const dirListing = await apiRequest(baseUrl, token, "GET", "/v1/fs/directories");
  assert.equal(dirListing.status, 200);
  assert.equal(dirListing.body.path, "");
  assert.ok(Array.isArray(dirListing.body.roots) && dirListing.body.roots.length > 0);
  assert.ok(Array.isArray(dirListing.body.entries));
  const dirPath = await apiRequest(
    baseUrl,
    token,
    "GET",
    `/v1/fs/directories?path=${encodeURIComponent(profile.dir)}`,
  );
  assert.equal(dirPath.status, 200);
  assert.equal(dirPath.body.path, profile.dir);
  assert.ok(dirPath.body.entries.some((entry) => entry.name === "workspace-project"));
  assert.ok(!dirPath.body.entries.some((entry) => entry.name === "workspace-file.txt"));
  const badQuery = await apiRequest(baseUrl, token, "GET", "/v1/fs/directories?other=1");
  assert.equal(badQuery.status, 400);
  const badDir = await apiRequest(
    baseUrl,
    token,
    "GET",
    `/v1/fs/directories?path=${encodeURIComponent(path.join(profile.dir, "nope"))}`,
  );
  assert.equal(badDir.status, 400);
  const relativeDir = await apiRequest(baseUrl, token, "GET", "/v1/fs/directories?path=.");
  assert.equal(relativeDir.status, 400);
  const blankDir = await apiRequest(baseUrl, token, "GET", "/v1/fs/directories?path=%20%20");
  assert.equal(blankDir.status, 400);
  const tildeDir = await apiRequest(
    baseUrl,
    token,
    "GET",
    `/v1/fs/directories?path=${encodeURIComponent("~")}`,
  );
  assert.equal(tildeDir.status, 400);
  const emptyPath = await apiRequest(baseUrl, token, "GET", "/v1/fs/directories?path=");
  assert.equal(emptyPath.status, 200);
  assert.equal(emptyPath.body.path, "");

  const session = await createSession({ title: "归档会话", workspaceId: workspace.id });
  assert.equal(session.workspaceId, workspace.id);
  const archived = await apiRequest(baseUrl, token, "PATCH", `/v1/sessions/${session.id}`, {
    archived: true,
  });
  assert.equal(archived.status, 200);
  assert.equal(archived.body.session.archived, true);
  assert.equal(archived.body.session.title, "归档会话");
  const renamed = await apiRequest(baseUrl, token, "PATCH", `/v1/sessions/${session.id}`, {
    title: "改名会话",
    archived: false,
  });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.session.title, "改名会话");
  assert.equal(renamed.body.session.archived, false);
  const emptyPatch = await apiRequest(baseUrl, token, "PATCH", `/v1/sessions/${session.id}`, {});
  assert.equal(emptyPatch.status, 400);

  const updated = await apiRequest(baseUrl, token, "PATCH", `/v1/workspaces/${workspace.id}`, {
    name: "改名工作区",
    path: movedDir,
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.workspace.name, "改名工作区");
  assert.equal(updated.body.workspace.path, movedDir);
  const movedSession = await apiRequest(baseUrl, token, "GET", `/v1/sessions/${session.id}`);
  assert.equal(movedSession.body.session.workingDirectory, movedDir);

  const afterCreate = await apiRequest(baseUrl, token, "GET", "/v1/workspaces");
  assert.equal(afterCreate.body.workspaces[0].id, workspace.id);
  const orderIds = [
    defaultWorkspace.id,
    ...afterCreate.body.workspaces
      .filter((item) => item.id !== defaultWorkspace.id)
      .map((item) => item.id),
  ];
  const reordered = await apiRequest(baseUrl, token, "PUT", "/v1/workspaces/order", {
    ids: orderIds,
  });
  assert.equal(reordered.status, 200);
  assert.deepEqual(
    reordered.body.workspaces.map((item) => item.id),
    orderIds,
  );
  const badOrder = await apiRequest(baseUrl, token, "PUT", "/v1/workspaces/order", {
    ids: [workspace.id],
  });
  assert.equal(badOrder.status, 400);

  const forbiddenDelete = await apiRequest(baseUrl, token, "DELETE", "/v1/workspaces/default");
  assert.equal(forbiddenDelete.status, 400);

  const removed = await apiRequest(baseUrl, token, "DELETE", `/v1/workspaces/${workspace.id}`);
  assert.equal(removed.status, 204);
  assert.equal((await apiRequest(baseUrl, token, "GET", `/v1/sessions/${session.id}`)).status, 404);
});
