import http from "node:http";

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && typeof part.text === "string") return part.text;
        return "";
      })
      .join("\n");
  }
  return "";
}

function stripContext(text) {
  return text.replace(/^\[当前工作目录：[^\]]*\]\r?\n/, "");
}

function chunk(delta, finishReason = null) {
  return {
    id: "chatcmpl-mock",
    object: "chat.completion.chunk",
    created: 0,
    model: "mock",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
}

function beginSse(res) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
}

function sendChunk(res, payload) {
  if (res.writableEnded || res.destroyed) return;
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function endSse(res) {
  if (res.writableEnded || res.destroyed) return;
  res.write("data: [DONE]\n\n");
  res.end();
}

async function streamText(res, text) {
  beginSse(res);
  let closed = false;
  res.on("close", () => {
    closed = true;
  });
  const pieces = splitPieces(text);
  for (const piece of pieces) {
    if (closed) return;
    sendChunk(res, chunk({ role: "assistant", content: piece }));
    await delay(5);
  }
  if (closed) return;
  sendChunk(res, chunk({}, "stop"));
  endSse(res);
}

function splitPieces(text) {
  if (!text) return [];
  const chars = [...text];
  const pieces = [];
  for (let index = 0; index < chars.length; index += 3) {
    pieces.push(chars.slice(index, index + 3).join(""));
  }
  return pieces;
}

function streamToolCall(res, call) {
  beginSse(res);
  sendChunk(
    res,
    chunk({
      role: "assistant",
      tool_calls: [
        {
          index: 0,
          id: call.id,
          type: "function",
          function: { name: call.name, arguments: "" },
        },
      ],
    }),
  );
  sendChunk(
    res,
    chunk({
      tool_calls: [
        {
          index: 0,
          function: { arguments: JSON.stringify(call.args) },
        },
      ],
    }),
  );
  sendChunk(res, chunk({}, "tool_calls"));
  endSse(res);
}

async function streamSlow(res) {
  beginSse(res);
  let closed = false;
  res.on("close", () => {
    closed = true;
  });
  sendChunk(res, chunk({ role: "assistant", content: "慢速回答开始。" }));
  for (let index = 0; index < 40; index += 1) {
    await delay(150);
    if (closed) return;
    sendChunk(res, chunk({ content: `片段${index}。` }));
  }
  if (closed) return;
  sendChunk(res, chunk({}, "stop"));
  endSse(res);
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const part of req) chunks.push(part);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export async function startMockModelServer() {
  const requests = [];
  const modelRequests = [];
  const blockCounts = new Map();
  const server = http.createServer(async (req, res) => {
    try {
      const pathname = (req.url ?? "").split("?")[0] ?? "";
      if (req.method === "GET" && pathname.endsWith("/models")) {
        modelRequests.push({
          url: req.url,
          authorization: req.headers.authorization ?? null,
          apiKey: req.headers["x-api-key"] ?? null,
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            object: "list",
            data: [
              { id: "mock-model", object: "model" },
              { id: "mock-model-mini", object: "model" },
              { id: "mock-model-zeta", object: "model" },
            ],
          }),
        );
        return;
      }
      if (req.method !== "POST" || !pathname.endsWith("/chat/completions")) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "not found" } }));
        return;
      }
      const body = await readJsonBody(req);
      requests.push(body);
      const messages = Array.isArray(body.messages) ? body.messages : [];
      let lastUserIndex = -1;
      for (let index = messages.length - 1; index >= 0; index -= 1) {
        if (messages[index]?.role === "user") {
          lastUserIndex = index;
          break;
        }
      }
      const lastUserContent =
        lastUserIndex >= 0 ? extractText(messages[lastUserIndex]?.content) : "";
      const userText = stripContext(lastUserContent).trim();
      const afterUser = lastUserIndex >= 0 ? messages.slice(lastUserIndex + 1) : [];
      const toolMessages = afterUser.filter((message) => message?.role === "tool");
      const allText = JSON.stringify(messages);

      if (userText.includes("SLOW")) {
        await streamSlow(res);
        return;
      }

      if (userText.includes("BLOCK_ONCE")) {
        const count = (blockCounts.get(userText) ?? 0) + 1;
        blockCounts.set(userText, count);
        if (count <= 3) {
          res.writeHead(429, {
            "Content-Type": "application/json",
            "Retry-After": "0",
          });
          res.end(JSON.stringify({ error: { message: "mock rate limited" } }));
          return;
        }
        await streamText(res, "恢复成功");
        return;
      }

      if (userText.includes("REMEMBER:")) {
        if (toolMessages.length === 0) {
          const fact = userText.split("REMEMBER:")[1]?.trim() ?? "";
          streamToolCall(res, {
            id: "call_remember_1",
            name: "remember",
            args: { text: fact },
          });
          return;
        }
        await streamText(res, "已记住。");
        return;
      }

      if (userText.includes("READ_FILE:")) {
        const filePath = userText.split("READ_FILE:")[1]?.split(/\r?\n/)[0]?.trim() ?? "";
        if (toolMessages.length === 0) {
          streamToolCall(res, {
            id: "call_read_1",
            name: "read_file",
            args: { path: filePath },
          });
          return;
        }
        const toolContent = extractText(toolMessages.at(-1)?.content);
        await streamText(res, `文件内容：${toolContent.slice(0, 300)}`);
        return;
      }

      if (userText.includes("SHELL_DELTA")) {
        if (toolMessages.length === 0) {
          const filler = "x".repeat(600);
          const command =
            process.platform === "win32"
              ? `echo delta-one & ping -n 2 127.0.0.1 >nul & echo delta-two & echo ${filler}`
              : `echo delta-one; sleep 1; echo delta-two; echo ${filler}`;
          streamToolCall(res, {
            id: "call_shell_delta_1",
            name: "shell",
            args: { command },
          });
          return;
        }
        await streamText(res, "已完成。");
        return;
      }

      if (userText.includes("什么颜色") || userText.includes("颜色是什么")) {
        const answer = allText.includes("蓝色") ? "你最喜欢的颜色是蓝色。" : "我还不知道你喜欢的颜色。";
        await streamText(res, answer);
        return;
      }

      await streamText(res, `回显：${userText}`);
    } catch (error) {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: error instanceof Error ? error.message : String(error) } }));
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("mock model server has no port");
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    port: address.port,
    requests,
    modelRequests,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
        server.closeAllConnections();
      }),
  };
}
