import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { startMockModelServer } from "../fixtures/mock-model-server.mjs";
import { createTempProfile } from "../fixtures/temp-profile.mjs";
import {
  apiRequest,
  delay,
  forceCleanupRuntime,
  readJson,
  runCli,
  startServiceChild,
  waitFor,
  waitForService,
} from "../fixtures/service-process.mjs";

test("complete local agent flow: tools, shared memory, concurrency, cancel, restart, delete, persistence", async (t) => {
  const mock = await startMockModelServer();
  const profile = createTempProfile({ baseUrl: mock.baseUrl });
  t.after(async () => {
    await forceCleanupRuntime(profile.home);
    await mock.close();
    try {
      profile.cleanup();
    } catch {
      // Best effort cleanup.
    }
  });
  const home = profile.home;
  const workspace = profile.paths.workspaceDir;

  // 1. CLI auto-starts the service and completes a turn.
  const firstRun = await runCli(home, ["run", "你好"], { cwd: workspace });
  assert.equal(firstRun.code, 0, firstRun.stderr);
  assert.equal(firstRun.stdout, "回显：你好\n");
  let ready = await waitForService(home);
  const api = (method, route, body) =>
    apiRequest(
      `http://127.0.0.1:${ready.discovery.port}`,
      ready.discovery.token,
      method,
      route,
      body,
    );

  const initialSessions = await api("GET", "/v1/sessions");
  assert.equal(initialSessions.body.sessions.length, 1);
  const firstSessionId = initialSessions.body.sessions[0].session.id;
  assert.equal(initialSessions.body.sessions[0].status, "idle");
  assert.equal(initialSessions.body.sessions[0].lastTurn.status, "completed");

  // 1b. Web UI is served by the same local service with the injected boot token.
  const webBase = `http://127.0.0.1:${ready.discovery.port}`;
  const webPage = await fetch(`${webBase}/`);
  assert.equal(webPage.status, 200);
  const webHtml = await webPage.text();
  const bootMatch = /window\.__HIPS_BOOT__ = (\{.*?\});/.exec(webHtml);
  assert.ok(bootMatch, "web page must contain boot config");
  assert.equal(JSON.parse(bootMatch[1]).token, ready.discovery.token);
  const scriptPath = /src="(\/assets\/[^"]+\.js)"/.exec(webHtml)?.[1];
  assert.ok(scriptPath, "web page must reference built JS");
  const scriptResponse = await fetch(`${webBase}${scriptPath}`);
  assert.equal(scriptResponse.status, 200);
  assert.match(scriptResponse.headers.get("content-type"), /^text\/javascript/);

  // 2. Built-in hibo tool call.
  fs.writeFileSync(path.join(workspace, "hello.txt"), "hello-from-file\n", "utf8");
  const toolRun = await runCli(home, ["run", "READ_FILE: hello.txt"], { cwd: workspace });
  assert.equal(toolRun.code, 0, toolRun.stderr);
  assert.match(toolRun.stdout, /hello-from-file/);
  assert.match(toolRun.stderr, /\[工具\] read_file/);
  assert.match(toolRun.stderr, /\[工具结果\] ok/);

  // 3. Shared memory across sessions.
  const rememberRun = await runCli(home, ["run", "REMEMBER: 用户最喜欢的颜色是蓝色"], {
    cwd: workspace,
  });
  assert.equal(rememberRun.code, 0, rememberRun.stderr);
  assert.match(rememberRun.stdout, /已记住/);
  const recallRun = await runCli(home, ["run", "用户最喜欢什么颜色？"], { cwd: workspace });
  assert.equal(recallRun.code, 0, recallRun.stderr);
  assert.match(recallRun.stdout, /蓝色/);
  assert.equal(fs.existsSync(profile.paths.memoryFile), true);
  assert.match(fs.readFileSync(profile.paths.memoryFile, "utf8"), /蓝色/);
  const recallRequest = mock.requests.find((request) => {
    const messages = request.messages ?? [];
    const user = [...messages].reverse().find((message) => message.role === "user");
    return typeof user?.content === "string" && user.content.includes("什么颜色");
  });
  assert.ok(recallRequest, "recall request should reach the model");
  assert.match(JSON.stringify(recallRequest.messages), /蓝色/);

  // 4. Concurrent sessions with different working directories.
  const dirA = path.join(profile.dir, "project-a");
  const dirB = path.join(profile.dir, "project-b");
  fs.mkdirSync(dirA);
  fs.mkdirSync(dirB);
  const [runA, runB] = await Promise.all([
    runCli(home, ["run", "任务A"], { cwd: dirA }),
    runCli(home, ["run", "任务B"], { cwd: dirB }),
  ]);
  assert.equal(runA.code, 0, runA.stderr);
  assert.equal(runB.code, 0, runB.stderr);
  assert.equal(runA.stdout, "回显：任务A\n");
  assert.equal(runB.stdout, "回显：任务B\n");
  const modelTexts = mock.requests.map((request) => JSON.stringify(request.messages ?? []));
  assert.ok(modelTexts.some((text) => text.includes(dirA.replaceAll("\\", "\\\\")) && text.includes("任务A")));
  assert.ok(modelTexts.some((text) => text.includes(dirB.replaceAll("\\", "\\\\")) && text.includes("任务B")));
  const afterConcurrent = await api("GET", "/v1/sessions");
  const sessionA = afterConcurrent.body.sessions.find(
    (item) => item.session.workingDirectory === dirA,
  );
  const sessionB = afterConcurrent.body.sessions.find(
    (item) => item.session.workingDirectory === dirB,
  );
  assert.ok(sessionA && sessionB);
  assert.equal(sessionA.session.title, "任务A");
  assert.equal(sessionB.session.title, "任务B");

  // 5. Slow turn: restart guard, cancel, and CLI exit code 130.
  const slowPromise = runCli(home, ["run", "SLOW"], { cwd: workspace });
  let slowSession = null;
  await waitFor(async () => {
    const list = await api("GET", "/v1/sessions");
    const found = list.body.sessions.find((item) => item.session.title === "SLOW");
    if (found?.status === "running") {
      slowSession = found.session;
      return true;
    }
    return false;
  }, 5_000, 40);
  assert.ok(slowSession);
  await delay(250);
  const busyRestart = await api("POST", "/v1/host/restart", {});
  assert.equal(busyRestart.status, 409);
  assert.equal(busyRestart.body.error.code, "busy");
  const cancelled = await api("POST", `/v1/sessions/${slowSession.id}/cancel`, {});
  assert.equal(cancelled.status, 202);
  const slowResult = await slowPromise;
  assert.equal(slowResult.code, 130, slowResult.stderr);
  assert.match(slowResult.stdout, /慢速回答开始/);
  assert.match(slowResult.stderr, /\[已取消\]/);
  await waitFor(async () => (await api("GET", `/v1/sessions/${slowSession.id}`)).body.status === "idle", 5_000, 50);
  const slowDetail = await api("GET", `/v1/sessions/${slowSession.id}`);
  assert.equal(slowDetail.body.snapshot.turns.at(-1).status, "canceled");
  const slowEvents = await api("GET", `/v1/sessions/${slowSession.id}/events?after=0`);
  assert.equal(slowEvents.body.events.at(-1).type, "turn.ended");
  assert.equal(slowEvents.body.events.at(-1).data.end.status, "canceled");

  // 6. Restart host, then continue an existing session with new hibo pid.
  const beforeRestart = readJson(profile.paths.hiboApiFile);
  const restarted = await runCli(home, ["restart"]);
  assert.equal(restarted.code, 0, restarted.stderr);
  assert.match(restarted.stdout, /hibo Host 已重启/);
  const afterRestart = readJson(profile.paths.hiboApiFile);
  assert.notEqual(afterRestart.pid, beforeRestart.pid);
  const continued = await runCli(home, ["run", "--session", firstSessionId, "重启后继续"], {
    cwd: workspace,
  });
  assert.equal(continued.code, 0, continued.stderr);
  assert.equal(continued.stdout, "回显：重启后继续\n");
  const firstDetail = await api("GET", `/v1/sessions/${firstSessionId}`);
  assert.equal(firstDetail.body.snapshot.turns.length, 2);
  assert.equal(firstDetail.body.snapshot.turns[0].final_text, "回显：你好");

  // 7. Delete session removes metadata and hibo execution data, keeps shared memory.
  const rememberSession = afterConcurrent.body.sessions.find((item) =>
    item.session.title.startsWith("REMEMBER:"),
  );
  assert.ok(rememberSession);
  const rememberId = rememberSession.session.id;
  assert.equal(
    (await api("DELETE", `/v1/sessions/${rememberId}`)).status,
    204,
  );
  assert.equal(fs.existsSync(path.join(profile.paths.sessionMetaDir, `${rememberId}.json`)), false);
  assert.equal(fs.existsSync(path.join(profile.paths.dataDir, "sessions", `${rememberId}.jsonl`)), false);
  assert.equal(fs.existsSync(path.join(profile.paths.dataDir, "events", `${rememberId}.jsonl`)), false);
  assert.match(fs.readFileSync(profile.paths.memoryFile, "utf8"), /蓝色/);
  const recallAfterDelete = await runCli(home, ["run", "用户最喜欢什么颜色？"], { cwd: workspace });
  assert.equal(recallAfterDelete.code, 0, recallAfterDelete.stderr);
  assert.match(recallAfterDelete.stdout, /蓝色/);

  // 8. Graceful stop, then auto-start again with sessions and memory intact.
  const stop = await runCli(home, ["stop"]);
  assert.equal(stop.code, 0, stop.stderr);
  assert.equal(fs.existsSync(profile.paths.serviceFile), false);
  assert.equal(fs.existsSync(profile.paths.hiboApiFile), false);
  const restartedRun = await runCli(home, ["run", "--session", firstSessionId, "再次启动"], {
    cwd: workspace,
  });
  assert.equal(restartedRun.code, 0, restartedRun.stderr);
  assert.equal(
    restartedRun.stdout,
    "回显：再次启动\n",
    JSON.stringify({ stderr: restartedRun.stderr }),
  );
  ready = await waitForService(home);
  const persisted = await api("GET", `/v1/sessions/${firstSessionId}`);
  assert.equal(persisted.body.snapshot.turns.length, 3);
  const recallAfterRestart = await runCli(home, ["run", "用户最喜欢什么颜色？"], { cwd: workspace });
  assert.equal(recallAfterRestart.code, 0, recallAfterRestart.stderr);
  assert.match(recallAfterRestart.stdout, /蓝色/);

  const stopAgain = await runCli(home, ["stop"]);
  assert.equal(stopAgain.code, 0, stopAgain.stderr);
});

test("workspace and session tools work end to end with foreground --home and archived sessions", async (t) => {
  const mock = await startMockModelServer();
  const profile = createTempProfile({ baseUrl: mock.baseUrl });
  const home = profile.home;
  t.after(async () => {
    await forceCleanupRuntime(home);
    await mock.close();
    try {
      profile.cleanup();
    } catch {
      // Best effort cleanup.
    }
  });

  // Foreground service started with --home only (no HIPS_HOME in this process env).
  const service = await startServiceChild(home);
  t.after(async () => {
    try {
      await service.stop();
    } catch {
      // Already stopped.
    }
  });
  const baseUrl = service.ready.baseUrl;
  const token = service.ready.discovery.token;
  const api = (method, route, body) =>
    apiRequest(baseUrl, token, method, route, body);

  const skillFile = path.join(profile.paths.skillsDir, "hips-workspace-tools", "SKILL.md");
  assert.equal(fs.existsSync(skillFile), true);
  assert.match(fs.readFileSync(skillFile, "utf8"), /hips workspace create/);

  const projectDir = path.join(profile.dir, "e2e-project");
  const movedDir = path.join(profile.dir, "e2e-moved");
  fs.mkdirSync(projectDir);
  fs.mkdirSync(movedDir);

  const created = await runCli(home, [
    "workspace",
    "create",
    "--path",
    projectDir,
    "--name",
    "端到端工作区",
  ]);
  assert.equal(created.code, 0, created.stderr);
  const workspaceId = /已创建工作区 (w_[0-9a-f]{32})/.exec(created.stdout)?.[1];
  assert.ok(workspaceId, created.stdout);

  const session = await runCli(home, [
    "session",
    "create",
    "--workspace",
    workspaceId,
    "--title",
    "端到端会话",
  ]);
  assert.equal(session.code, 0, session.stderr);
  const sessionId = /已创建会话 (s_[0-9a-f]{32})/.exec(session.stdout)?.[1];
  assert.ok(sessionId, session.stdout);

  const submitted = await runCli(home, ["run", "--session", sessionId, "端到端消息"]);
  assert.equal(submitted.code, 0, submitted.stderr);
  assert.equal(submitted.stdout, "回显：端到端消息\n");

  const archived = await runCli(home, ["session", "archive", sessionId]);
  assert.equal(archived.code, 0, archived.stderr);
  const archivedList = await api("GET", "/v1/sessions");
  const archivedSummary = archivedList.body.sessions.find(
    (item) => item.session.id === sessionId,
  );
  assert.equal(archivedSummary.session.archived, true);
  assert.equal(archivedSummary.session.workspaceId, workspaceId);

  const moved = await runCli(home, [
    "workspace",
    "set-path",
    workspaceId,
    "--path",
    movedDir,
  ]);
  assert.equal(moved.code, 0, moved.stderr);
  const movedDetail = await api("GET", `/v1/sessions/${sessionId}`);
  assert.equal(movedDetail.body.session.workingDirectory, movedDir);

  const second = await runCli(home, [
    "session",
    "create",
    "--workspace",
    workspaceId,
    "--title",
    "待级联删除",
  ]);
  assert.equal(second.code, 0, second.stderr);
  const secondId = /已创建会话 (s_[0-9a-f]{32})/.exec(second.stdout)?.[1];
  assert.ok(secondId, second.stdout);

  const removed = await runCli(home, ["workspace", "delete", workspaceId]);
  assert.equal(removed.code, 0, removed.stderr);
  assert.equal((await api("GET", `/v1/sessions/${sessionId}`)).status, 404);
  assert.equal((await api("GET", `/v1/sessions/${secondId}`)).status, 404);
  const workspaces = await api("GET", "/v1/workspaces");
  assert.equal(workspaces.body.workspaces.some((item) => item.id === workspaceId), false);
  assert.equal(workspaces.body.workspaces.some((item) => item.id === "default"), true);
});

test("model settings update applies with host restart and keeps the saved api key", async (t) => {
  const mock = await startMockModelServer();
  const profile = createTempProfile({ baseUrl: mock.baseUrl });
  const home = profile.home;
  t.after(async () => {
    await forceCleanupRuntime(home);
    await mock.close();
    try {
      profile.cleanup();
    } catch {
      // Best effort cleanup.
    }
  });
  const service = await startServiceChild(home);
  t.after(async () => {
    try {
      await service.stop();
    } catch {
      // Already stopped.
    }
  });
  const baseUrl = service.ready.baseUrl;
  const token = service.ready.discovery.token;
  const api = (method, route, body) =>
    apiRequest(baseUrl, token, method, route, body);

  const initial = await api("GET", "/v1/settings/model");
  assert.equal(initial.status, 200);
  assert.equal(initial.body.modelConfig.provider, "openai-compatible");
  assert.equal(initial.body.modelConfig.model, "mock-model");
  assert.equal(initial.body.modelConfig.apiKeyConfigured, true);
  assert.doesNotMatch(JSON.stringify(initial.body), /test-key|api_key/);

  const beforePid = readJson(profile.paths.hiboApiFile).pid;
  const updated = await api("PUT", "/v1/settings/model", {
    provider: "openai-compatible",
    baseUrl: mock.baseUrl,
    model: "mock-model-next",
    thinking: "high",
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.info.host.status, "running");
  assert.equal(updated.body.modelConfig.model, "mock-model-next");
  assert.equal(updated.body.modelConfig.thinking, "high");
  assert.equal(updated.body.modelConfig.apiKeyConfigured, true);
  assert.doesNotMatch(JSON.stringify(updated.body), /test-key|api_key/);
  assert.notEqual(readJson(profile.paths.hiboApiFile).pid, beforePid);
  const config = fs.readFileSync(profile.paths.configFile, "utf8");
  assert.match(config, /^model = "mock-model-next"$/m);
  assert.match(config, /^api_key = "test-key"$/m);

  const run = await runCli(home, ["run", "你好"], { cwd: profile.paths.workspaceDir });
  assert.equal(run.code, 0, run.stderr);
  assert.equal(run.stdout, "回显：你好\n");
});
