import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { startFakeHipsService } from "../fixtures/fake-service.mjs";
import { startMockModelServer } from "../fixtures/mock-model-server.mjs";
import {
  apiRequest,
  cliMain,
  delay,
  forceCleanupRuntime,
  readJson,
  runCli,
  startServiceChild,
  waitFor,
  waitForService,
} from "../fixtures/service-process.mjs";

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

function tempHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hips-cli-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, ".hips");
}

test("help, version and unknown commands use documented exit codes", async (t) => {
  const home = tempHome(t);
  const help = await runCli(home, ["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /hips/);
  assert.match(help.stdout, /run/);
  const version = await runCli(home, ["--version"]);
  assert.equal(version.code, 0);
  assert.equal(version.stdout.trim(), "hips 0.1.0");
  const unknown = await runCli(home, ["nope"]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /未知命令/);
  const stop = await runCli(home, ["stop"]);
  assert.equal(stop.code, 0);
  assert.match(stop.stdout, /本地服务未运行/);
  assert.equal(fs.existsSync(path.join(home, "run", "service.json")), false);
});

test("init defaults to DeepSeek and refuses invalid input or repeat init", async (t) => {
  const mock = await startMockModelServer();
  t.after(() => mock.close());
  const defaultsHome = tempHome(t);
  const defaults = await runCli(defaultsHome, ["init"]);
  assert.equal(defaults.code, 0, defaults.stderr);
  const defaultsConfig = fs.readFileSync(path.join(defaultsHome, "config.toml"), "utf8");
  assert.match(defaultsConfig, /^provider = "openai-compatible"$/m);
  assert.match(defaultsConfig, /^base_url = "https:\/\/api\.deepseek\.com\/v1"$/m);
  assert.match(defaultsConfig, /^model = "deepseek-chat"$/m);
  assert.match(defaultsConfig, /^api_key = ""$/m);

  const home = tempHome(t);
  const badProvider = await runCli(home, [
    "init",
    "--provider",
    "bad",
    "--base-url",
    mock.baseUrl,
    "--model",
    "mock-model",
  ]);
  assert.equal(badProvider.code, 1);
  assert.match(badProvider.stderr, /不支持的模型协议/);

  const created = await runCli(home, [
    "init",
    "--provider",
    "openai-compatible",
    "--base-url",
    mock.baseUrl,
    "--model",
    "mock-model",
    "--api-key",
    "secret-key-value",
  ]);
  assert.equal(created.code, 0, created.stderr);
  assert.match(created.stdout, /config\.toml/);
  assert.doesNotMatch(created.stdout, /secret-key-value/);
  const config = fs.readFileSync(path.join(home, "config.toml"), "utf8");
  assert.match(config, /model = "mock-model"/);
  assert.doesNotMatch(created.stderr, /secret-key-value/);

  const repeat = await runCli(home, [
    "init",
    "--base-url",
    mock.baseUrl,
    "--model",
    "other",
  ]);
  assert.equal(repeat.code, 1);
  assert.match(repeat.stderr, /已初始化/);
  assert.equal(fs.readFileSync(path.join(home, "config.toml"), "utf8"), config);

  const repeatWithoutFlags = await runCli(home, ["init"]);
  assert.equal(repeatWithoutFlags.code, 1);
  assert.match(repeatWithoutFlags.stderr, /已初始化/);
  assert.doesNotMatch(repeatWithoutFlags.stderr, /缺少 --base-url/);
});

test("run auto-starts the service, chat is interactive, sessions list and stop clean up", async (t) => {
  const mock = await startMockModelServer();
  t.after(() => mock.close());
  const home = tempHome(t);
  const project = path.join(path.dirname(home), "project");
  fs.mkdirSync(project);
  const init = await runCli(home, [
    "init",
    "--base-url",
    mock.baseUrl,
    "--model",
    "mock-model",
    "--api-key",
    "test-key",
  ]);
  assert.equal(init.code, 0, init.stderr);
  t.after(async () => {
    await forceCleanupRuntime(home);
  });

  const first = await runCli(home, ["run", "你好"], { cwd: project });
  assert.equal(first.code, 0, first.stderr);
  assert.equal(first.stdout, "回显：你好\n");
  assert.equal(first.stderr, "");
  assert.equal(fs.existsSync(path.join(home, "run", "service.json")), true);

  const sessions = await runCli(home, ["sessions"]);
  assert.equal(sessions.code, 0, sessions.stderr);
  assert.match(sessions.stdout, /idle/);
  assert.match(sessions.stdout, /你好/);
  assert.match(sessions.stdout, new RegExp(project.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

  const serviceFiles = fs.readdirSync(path.join(home, "app", "session-meta"));
  const sessionId = serviceFiles[0].replace(/\.json$/, "");

  const followUp = await runCli(home, ["run", "--session", sessionId, "继续"], { cwd: project });
  assert.equal(followUp.code, 0, followUp.stderr);
  assert.equal(followUp.stdout, "回显：继续\n");

  const discovery = await waitForService(home);
  const detail = await apiRequest(
    discovery.baseUrl,
    discovery.discovery.token,
    "GET",
    `/v1/sessions/${sessionId}`,
  );
  assert.equal(detail.body.session.workingDirectory, project);
  assert.equal(detail.body.snapshot.turns.length, 2);

  const missing = await runCli(home, ["run", "--session", "s_missing", "x"]);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /会话不存在/);

  const badDelivery = await runCli(home, ["run", "x", "--delivery", "later"]);
  assert.equal(badDelivery.code, 1);
  assert.match(badDelivery.stderr, /delivery/);

  const chat = await runCli(home, ["chat"], { cwd: project, input: "你好\n/exit\n" });
  assert.equal(chat.code, 0, chat.stderr);
  assert.match(chat.stdout, /回显：你好/);
  assert.match(chat.stderr, /终端会话/);
  assert.equal(mock.requests.length, 3);

  const restart = await runCli(home, ["restart"]);
  assert.equal(restart.code, 0, restart.stderr);
  assert.match(restart.stdout, /hibo Host 已重启/);
  assert.match(restart.stdout, /mock-model|default/);
  assert.equal(typeof readJson(path.join(home, "run", "api.json"))?.pid, "number");

  const toolDir = path.join(path.dirname(home), "cli-workspace-tools");
  fs.mkdirSync(toolDir);
  const wsCreate = await runCli(home, [
    "workspace",
    "create",
    "--path",
    toolDir,
    "--name",
    "工具区",
  ]);
  assert.equal(wsCreate.code, 0, wsCreate.stderr);
  const workspaceId = /已创建工作区 (w_[0-9a-f]{32})/.exec(wsCreate.stdout)?.[1];
  assert.ok(workspaceId, wsCreate.stdout);
  const wsList = await runCli(home, ["workspace", "list"]);
  assert.equal(wsList.code, 0, wsList.stderr);
  assert.match(wsList.stdout, new RegExp(workspaceId));
  assert.match(wsList.stdout, /工具区/);
  const sessionCreate = await runCli(home, [
    "session",
    "create",
    "--workspace",
    workspaceId,
    "--title",
    "工具会话",
  ]);
  assert.equal(sessionCreate.code, 0, sessionCreate.stderr);
  const toolSessionId = /已创建会话 (s_[0-9a-f]{32})/.exec(sessionCreate.stdout)?.[1];
  assert.ok(toolSessionId, sessionCreate.stdout);
  const sessionRename = await runCli(home, ["session", "rename", toolSessionId, "改名工具会话"]);
  assert.equal(sessionRename.code, 0, sessionRename.stderr);
  const sessionArchive = await runCli(home, ["session", "archive", toolSessionId]);
  assert.equal(sessionArchive.code, 0, sessionArchive.stderr);
  const wsSessions = await runCli(home, ["workspace", "sessions", workspaceId]);
  assert.equal(wsSessions.code, 0, wsSessions.stderr);
  assert.match(wsSessions.stdout, /改名工具会话/);
  assert.match(wsSessions.stdout, /是/);
  const sessionUnarchive = await runCli(home, ["session", "unarchive", toolSessionId]);
  assert.equal(sessionUnarchive.code, 0, sessionUnarchive.stderr);
  const sessionDelete = await runCli(home, ["session", "delete", toolSessionId]);
  assert.equal(sessionDelete.code, 0, sessionDelete.stderr);
  const wsRename = await runCli(home, ["workspace", "rename", workspaceId, "--name", "工具区2"]);
  assert.equal(wsRename.code, 0, wsRename.stderr);
  const wsDelete = await runCli(home, ["workspace", "delete", workspaceId]);
  assert.equal(wsDelete.code, 0, wsDelete.stderr);

  const servicePid = readJson(path.join(home, "run", "service.json")).pid;
  const stop = await runCli(home, ["stop"]);
  assert.equal(stop.code, 0, stop.stderr);
  assert.match(stop.stdout, /本地服务已停止/);
  assert.equal(isProcessAlive(servicePid), false);
  assert.equal(fs.existsSync(path.join(home, "run", "service.json")), false);
  assert.equal(fs.existsSync(path.join(home, "run", "service.lock")), false);
  assert.equal(fs.existsSync(path.join(home, "run", "api.json")), false);

  const again = await runCli(home, ["run", "再次启动"], { cwd: project });
  assert.equal(again.code, 0, again.stderr);
  assert.equal(again.stdout, "回显：再次启动\n");
  const stopAgain = await runCli(home, ["stop"]);
  assert.equal(stopAgain.code, 0, stopAgain.stderr);
});

test("run reconnects with the cursor and reconciles committed text after a dropped stream", async (t) => {
  const home = tempHome(t);
  const cwd = path.join(path.dirname(home), "project");
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(path.join(home, "run"), { recursive: true });
  const token = "fake-service-token";
  const sessionId = "s_fake_reconnect";
  const state = { sseAfters: [], messages: [] };
  const session = {
    schemaVersion: 1,
    id: sessionId,
    title: "重连会话",
    workingDirectory: cwd,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const sendJson = (res, status, body) => {
    const payload = Buffer.from(JSON.stringify(body));
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": payload.length,
    });
    res.end(payload);
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/health") {
      sendJson(res, 200, { status: "ok", version: "0.1.0", protocol: 1 });
      return;
    }
    if (req.headers.authorization !== `Bearer ${token}`) {
      sendJson(res, 401, { error: { code: "unauthorized", message: "unauthorized", retryable: false } });
      return;
    }
    if (req.method === "GET" && url.pathname === "/v1/info") {
      sendJson(res, 200, {
        version: "0.1.0",
        protocol: 1,
        home,
        defaultWorkspace: cwd,
        host: { status: "running", model: "mock" },
      });
      return;
    }
    if (req.method === "GET" && url.pathname === `/v1/sessions/${sessionId}`) {
      sendJson(res, 200, {
        session,
        status: "idle",
        snapshot: {
          session_id: sessionId,
          active_turn: null,
          pending_inputs: [],
          turns: [],
          blocked: null,
          next_seq: 1,
        },
      });
      return;
    }
    if (req.method === "POST" && url.pathname === `/v1/sessions/${sessionId}/messages`) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      state.messages.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      sendJson(res, 202, { message_id: "m_fake", seq: 2, accepted_at: new Date().toISOString() });
      return;
    }
    if (req.method === "GET" && url.pathname === `/v1/sessions/${sessionId}/events`) {
      const after = Number(url.searchParams.get("after") ?? "0");
      if (!String(req.headers.accept ?? "").includes("text/event-stream")) {
        sendJson(res, 200, { nextCursor: String(after), events: [] });
        return;
      }
      state.sseAfters.push(after);
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
      });
      const now = new Date().toISOString();
      const send = (event) => {
        res.write(`data: ${JSON.stringify({ v: 1, ts: now, ...event })}\n\n`);
      };
      if (after < 4) {
        send({
          type: "message.accepted",
          cursor: "2",
          turn_id: null,
          data: {
            message_id: "m_fake",
            client_id: state.messages.at(-1)?.clientId,
            delivery: "steer",
            text: "任务",
            attachments: [],
          },
        });
        send({
          type: "turn.started",
          cursor: "3",
          turn_id: "t_fake",
          data: { turn_id: "t_fake", trigger_message_id: "m_fake" },
        });
        send({
          type: "input.consumed",
          cursor: "4",
          turn_id: "t_fake",
          data: { message_id: "m_fake", turn_id: "t_fake", kind: "initial", step: null },
        });
        send({
          type: "model.delta",
          cursor: null,
          turn_id: "t_fake",
          data: { turn_id: "t_fake", step: 0, attempt: 1, text: "前半" },
        });
        setTimeout(() => res.end(), 20);
        return;
      }
      send({
        type: "model.delta",
        cursor: null,
        turn_id: "t_fake",
        data: { turn_id: "t_fake", step: 0, attempt: 1, text: "中间后半段" },
      });
      send({
        type: "model.committed",
        cursor: "5",
        turn_id: "t_fake",
        data: {
          turn_id: "t_fake",
          step: 0,
          finish: "normal",
          usage: null,
          text: "前半中间后半段",
          tool_calls: [],
        },
      });
      send({
        type: "turn.ended",
        cursor: "6",
        turn_id: "t_fake",
        data: {
          turn_id: "t_fake",
          end: { status: "completed", reason: "complete", text: "前半中间后半段" },
        },
      });
      setTimeout(() => res.end(), 20);
      return;
    }
    sendJson(res, 404, { error: { code: "not_found", message: "not found", retryable: false } });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  );
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  fs.writeFileSync(
    path.join(home, "run", "service.json"),
    JSON.stringify({
      version: "0.1.0",
      protocol: 1,
      pid: process.pid,
      port: address.port,
      token,
      home,
      startedAt: new Date().toISOString(),
    }),
  );

  const result = await runCli(home, ["run", "--session", sessionId, "任务"], { cwd });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, "前半中间后半段\n");
  assert.match(result.stderr, /事件流中断，按游标重连/);
  assert.deepEqual(state.sseAfters, [1, 4]);
  assert.equal(state.messages.length, 1);
  assert.equal(state.messages[0].text, "任务");
  assert.equal(state.messages[0].delivery, "steer");
  assert.ok(typeof state.messages[0].clientId === "string" && state.messages[0].clientId.length > 0);
});

test("run reconnects on a destroyed connection and ignores overlapping deltas", async (t) => {
  const home = tempHome(t);
  const fake = await startFakeHipsService(t, { home, firstConnection: "destroy" });
  const result = await runCli(fake.home, ["run", "--session", fake.sessionId, "任务"], {
    cwd: fake.cwd,
  });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, "前半中间后半段\n");
  assert.match(result.stderr, /事件流中断，按游标重连/);
  assert.deepEqual(fake.state.sseAfters, [1, 4]);
  assert.equal(fake.state.messages.length, 1);
});

test("chat exits 1 when event stream reconnect attempts are exhausted", async (t) => {
  const home = tempHome(t);
  const fake = await startFakeHipsService(t, { home, mode: "chat-incomplete" });
  const result = await runCli(fake.home, ["chat", "--session", fake.sessionId], {
    cwd: fake.cwd,
    input: "你好\n/exit\n",
    timeoutMs: 20_000,
  });
  assert.equal(result.code, 1, result.stderr);
  assert.match(result.stderr, /事件流中断且重连超时/);
  assert.equal(fake.state.messages.length, 1);
  assert.ok(fake.state.sseAfters.length >= 2);
});

test("service remembers its port, reports port conflicts, and accepts --port override", async (t) => {
  const home = tempHome(t);
  t.after(async () => {
    await forceCleanupRuntime(home);
  });
  const portFile = path.join(home, "app", "service-port");

  const first = await startServiceChild(home);
  const port = first.ready.discovery.port;
  await first.stop();
  assert.equal(fs.readFileSync(portFile, "utf8").trim(), String(port));

  const second = await startServiceChild(home);
  assert.equal(second.ready.discovery.port, port);
  await second.stop();

  const blocker = net.createServer();
  await new Promise((resolve, reject) => {
    blocker.once("error", reject);
    blocker.listen(port, "127.0.0.1", resolve);
  });
  t.after(
    () =>
      new Promise((resolve) => {
        blocker.close(() => resolve());
      }),
  );

  const conflict = await runCli(home, ["serve"], { timeoutMs: 15_000 });
  assert.equal(conflict.code, 1);
  assert.match(conflict.stderr, new RegExp(`端口 ${port} 已被占用`));
  assert.match(conflict.stderr, /hips serve --port/);
  assert.equal(fs.existsSync(path.join(home, "run", "service.json")), false);

  const autoConflict = await runCli(home, ["sessions"]);
  assert.equal(autoConflict.code, 1);
  assert.match(autoConflict.stderr, new RegExp(`端口 ${port} 已被占用`));

  const corruptHome = tempHome(t);
  fs.mkdirSync(path.join(corruptHome, "app"), { recursive: true });
  fs.writeFileSync(path.join(corruptHome, "app", "service-port"), "invalid\n");
  const corrupt = await runCli(corruptHome, ["sessions"]);
  assert.equal(corrupt.code, 1);
  assert.match(corrupt.stderr, /端口记录文件无效/);

  const reservation = net.createServer();
  await new Promise((resolve, reject) => {
    reservation.once("error", reject);
    reservation.listen(0, "127.0.0.1", resolve);
  });
  const freePort = reservation.address().port;
  await new Promise((resolve) => reservation.close(() => resolve()));

  const child = spawn(
    process.execPath,
    [cliMain, "--home", home, "serve", "--port", String(freePort)],
    { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  );
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  });
  const ready = await waitForService(home);
  assert.equal(ready.discovery.port, freePort);
  assert.equal(fs.readFileSync(portFile, "utf8").trim(), String(freePort));
  const stop = await apiRequest(
    ready.baseUrl,
    ready.discovery.token,
    "POST",
    "/v1/service/stop",
    {},
  );
  assert.equal(stop.status, 202);
  await waitFor(() => child.exitCode !== null, 10_000, 100);
});

test("serve auto-initializes DeepSeek defaults, refuses a duplicate, and stops cleanly", async (t) => {
  const home = tempHome(t);
  t.after(async () => {
    await forceCleanupRuntime(home);
  });

  const child = spawn(process.execPath, [cliMain, "--home", home, "serve"], {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  });
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));

  const ready = await waitForService(home);
  await waitFor(() => /本地服务已启动/.test(stdout), 5_000, 50);
  const autoConfig = fs.readFileSync(path.join(home, "config.toml"), "utf8");
  assert.match(autoConfig, /^base_url = "https:\/\/api\.deepseek\.com\/v1"$/m);
  assert.match(autoConfig, /^model = "deepseek-chat"$/m);
  assert.match(stdout, new RegExp(`http://127\\.0\\.0\\.1:${ready.discovery.port}`));
  assert.equal(stdout.includes(ready.discovery.token), false);
  assert.equal(stderr.includes(ready.discovery.token), false);

  const duplicate = await runCli(home, ["serve"]);
  assert.equal(duplicate.code, 1);
  assert.match(duplicate.stderr, /本地服务已在运行/);

  const stop = await apiRequest(
    ready.baseUrl,
    ready.discovery.token,
    "POST",
    "/v1/service/stop",
    {},
  );
  assert.equal(stop.status, 202);
  const result = await Promise.race([
    exited,
    delay(10_000).then(() => {
      throw new Error("hips serve did not exit after stop");
    }),
  ]);
  assert.equal(result.code, 0, stderr);
  assert.equal(fs.existsSync(path.join(home, "run", "service.json")), false);
  assert.equal(fs.existsSync(path.join(home, "run", "service.lock")), false);
  assert.equal(fs.existsSync(path.join(home, "run", "api.json")), false);
});
