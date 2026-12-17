import fs from "node:fs";
import http from "node:http";
import path from "node:path";

function writeServiceDiscovery(home, port, token) {
  fs.mkdirSync(path.join(home, "run"), { recursive: true });
  fs.writeFileSync(
    path.join(home, "run", "service.json"),
    JSON.stringify({
      version: "0.1.0",
      protocol: 1,
      pid: process.pid,
      port,
      token,
      home,
      startedAt: new Date().toISOString(),
    }),
  );
}

function sendJson(res, status, body) {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": payload.length,
  });
  res.end(payload);
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/**
 * In-process fake of the local service HTTP contract, used to test CLI
 * reconnect behavior at the API boundary without involving real hibo.
 */
export async function startFakeHipsService(t, options) {
  const { home } = options;
  const mode = options.mode ?? "reconnect";
  const firstConnection = options.firstConnection ?? "end";
  const cwd = path.join(path.dirname(home), "project");
  fs.mkdirSync(cwd, { recursive: true });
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

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, { status: "ok", version: "0.1.0", protocol: 1 });
        return;
      }
      if (req.headers.authorization !== `Bearer ${token}`) {
        sendJson(res, 401, {
          error: { code: "unauthorized", message: "unauthorized", retryable: false },
        });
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
        state.messages.push(await readJson(req));
        sendJson(res, 202, {
          message_id: "m_fake",
          seq: 2,
          accepted_at: new Date().toISOString(),
        });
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
        if (mode === "chat-incomplete") {
          res.end();
          return;
        }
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
          if (firstConnection === "destroy") {
            setTimeout(() => res.destroy(), 30);
          } else {
            setTimeout(() => res.end(), 20);
          }
          return;
        }
        // Overlapping delta after reconnect must be ignored in favor of the committed text.
        send({
          type: "model.delta",
          cursor: null,
          turn_id: "t_fake",
          data: { turn_id: "t_fake", step: 0, attempt: 1, text: "前半中间后半段" },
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
    } catch (error) {
      if (!res.headersSent) sendJson(res, 500, { error: { message: String(error) } });
      else res.destroy();
    }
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
  if (!address || typeof address === "string") throw new Error("fake service has no port");
  writeServiceDiscovery(home, address.port, token);
  return { home, cwd, token, sessionId, state };
}
