import { randomUUID } from "node:crypto";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { hipsPaths } from "../shared/paths.js";
import {
  DELIVERIES,
  type Delivery,
  type MessageReceipt,
  type ServiceInfo,
  type SessionMeta,
  type SessionSnapshot,
  type SessionSummary,
  type WorkspaceMeta,
} from "../shared/protocol.js";
import {
  DEFAULT_MODEL_BASE_URL,
  DEFAULT_MODEL_NAME,
  initProfile,
  isProfileInitialized,
  MODEL_PROVIDERS,
  type ModelProvider,
} from "../service/profile.js";
import {
  CliError,
  ensureService,
  findRunningService,
  waitForStartingService,
  type LocalServiceClient,
} from "./local-client.js";

export const USAGE = {
  global: `hips —— hi-agent-plus 本地智能体 CLI

用法:
  hips [--home <dir>] <command> [options]

命令:
  init       初始化数据目录与模型配置
  serve      在前台启动本地服务
  run        提交一次任务并等待结果
  chat       进入交互式多轮会话
  sessions   列出会话
  workspace  管理工作区（list/create/rename/set-path/delete/sessions）
  session    管理会话（create/rename/archive/unarchive/delete）
  restart    重启唯一 hibo Host，使配置和技能生效
  stop       停止本地服务及其 hibo Host

全局参数:
  --home <dir>   数据目录（默认 $HIPS_HOME 或 ~/.hips）
  -h, --help     显示帮助
  --version      显示版本
`,
  init: "用法: hips init [--provider <openai-compatible|anthropic>] [--base-url <url>] [--model <name>] [--api-key <key>]",
  serve: "用法: hips serve [--port <端口>]",
  run: "用法: hips run <text...> [--session <id>] [--cwd <dir>] [--delivery <steer|interrupt|next_turn>]",
  chat: "用法: hips chat [--session <id>] [--cwd <dir>]",
  sessions: "用法: hips sessions",
  workspace: `用法: hips workspace <子命令> [options]
  list
  create --path <绝对路径> [--name <名称>]
  rename <工作区ID> --name <名称>
  set-path <工作区ID> --path <绝对路径>
  delete <工作区ID>
  sessions <工作区ID>`,
  session: `用法: hips session <子命令> [options]
  create --workspace <工作区ID> [--title <标题>]
  rename <会话ID> <新标题>
  archive <会话ID>
  unarchive <会话ID>
  delete <会话ID>`,
  restart: "用法: hips restart",
  stop: "用法: hips stop",
} as const;

interface ParsedOptions {
  values: Record<string, string>;
  flags: Set<string>;
  positionals: string[];
}

function parseOptions(
  args: string[],
  valueOptions: readonly string[],
  flagOptions: readonly string[] = ["help"],
): ParsedOptions {
  const values: Record<string, string> = {};
  const flags = new Set<string>();
  const positionals: string[] = [];
  let endOfOptions = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    if (endOfOptions) {
      positionals.push(arg);
      continue;
    }
    if (arg === "--") {
      endOfOptions = true;
      continue;
    }
    if (arg === "-h") {
      flags.add("help");
      continue;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
      if (valueOptions.includes(name)) {
        let value: string;
        if (eq >= 0) {
          value = arg.slice(eq + 1);
        } else {
          const next = args[index + 1];
          if (next === undefined) throw new CliError(`--${name} 需要参数`);
          value = next;
          index += 1;
        }
        values[name] = value;
      } else if (flagOptions.includes(name)) {
        flags.add(name);
      } else {
        throw new CliError(`未知参数: --${name}`);
      }
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1) {
      throw new CliError(`未知参数: ${arg}`);
    }
    positionals.push(arg);
  }
  return { values, flags, positionals };
}

function out(text: string): void {
  process.stdout.write(text);
}

function err(text: string): void {
  process.stderr.write(text);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function oneLine(text: string, maxLength: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  return normalized.length > maxLength ? `${normalized.slice(0, maxLength)}…` : normalized;
}

function isBusySnapshot(snapshot: SessionSnapshot): boolean {
  return Boolean(snapshot.active_turn) || snapshot.pending_inputs.length > 0 || Boolean(snapshot.blocked);
}

function workspaceLabel(workspace: WorkspaceMeta): string {
  return workspace.name.trim() || path.basename(workspace.path) || workspace.path;
}

function printTable(header: string[], rows: string[][]): void {
  const widths = header.map((title, index) =>
    Math.max(displayWidth(title), ...rows.map((row) => displayWidth(row[index] ?? ""))),
  );
  const formatRow = (cells: string[]): string =>
    cells.map((cell, index) => padCell(cell, widths[index] ?? 0)).join("  ");
  out(`${formatRow(header).trimEnd()}\n`);
  for (const row of rows) out(`${formatRow(row).trimEnd()}\n`);
}

function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    width += code >= 0x2e80 ? 2 : 1;
  }
  return width;
}

function padCell(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - displayWidth(text)));
}

async function ask(question: string): Promise<string> {
  // Prompts go to stderr so stdout remains reserved for results.

  const rl = createInterface({
    input: process.stdin,
    output: process.stderr,
    terminal: Boolean(process.stdin.isTTY),
  });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

function promptHidden(question: string): Promise<string> {
  err(question);
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    let settled = false;
    const cleanup = (): void => {
      if (settled) return;
      settled = true;
      stdin.off("data", onData);
      try {
        stdin.setRawMode(false);
      } catch {
        // Ignore restore failure.
      }
      stdin.pause();
    };
    const finish = (callback: () => void): void => {
      cleanup();
      err("\n");
      callback();
    };
    const onData = (chunk: string): void => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") {
          finish(() => resolve(value));
          return;
        }
        if (char === "\u0003") {
          finish(() => reject(new CliError("已取消初始化", 130)));
          return;
        }
        if (char === "\u007f" || char === "\b") {
          const chars = [...value];
          chars.pop();
          value = chars.join("");
          continue;
        }
        if (char >= " ") value += char;
      }
    };
    stdin.on("data", onData);
  });
}

export async function commandInit(home: string, args: string[]): Promise<number> {
  const { values, flags } = parseOptions(args, ["provider", "base-url", "model", "api-key"]);
  if (flags.has("help")) {
    out(`${USAGE.init}\n`);
    return 0;
  }
  if (isProfileInitialized(home)) {
    throw new CliError(
      `已初始化: ${hipsPaths(home).configFile} 已存在。如需重建，请先手动备份并删除该文件`,
    );
  }
  const interactive = Boolean(process.stdin.isTTY);
  let providerRaw = values.provider?.trim();
  if (!providerRaw) {
    if (interactive) {
      providerRaw = (await ask("模型协议 (openai-compatible/anthropic) [openai-compatible]: ")).trim() || "openai-compatible";
    } else {
      providerRaw = "openai-compatible";
    }
  }
  if (!(MODEL_PROVIDERS as readonly string[]).includes(providerRaw)) {
    throw new CliError(`不支持的模型协议: ${providerRaw}（可选 openai-compatible、anthropic）`);
  }
  let baseUrl = values["base-url"]?.trim();
  if (!baseUrl) {
    if (providerRaw === "openai-compatible") {
      baseUrl = interactive
        ? (await ask(`模型 Base URL [${DEFAULT_MODEL_BASE_URL}]: `)).trim() ||
          DEFAULT_MODEL_BASE_URL
        : DEFAULT_MODEL_BASE_URL;
    } else if (!interactive) {
      throw new CliError("缺少 --base-url（非交互式终端不能提示输入）");
    } else {
      baseUrl = (await ask("模型 Base URL: ")).trim();
    }
  }
  let model = values.model?.trim();
  if (!model) {
    if (providerRaw === "openai-compatible") {
      model = interactive
        ? (await ask(`模型名称 [${DEFAULT_MODEL_NAME}]: `)).trim() || DEFAULT_MODEL_NAME
        : DEFAULT_MODEL_NAME;
    } else if (!interactive) {
      throw new CliError("缺少 --model（非交互式终端不能提示输入）");
    } else {
      model = (await ask("模型名称: ")).trim();
    }
  }
  let apiKey = values["api-key"];
  if (apiKey === undefined) {
    if (interactive) {
      apiKey = await promptHidden("API Key（可留空，不显示输入）: ");
    } else {
      apiKey = "";
    }
  }
  const paths = initProfile(home, {
    provider: providerRaw as ModelProvider,
    baseUrl: baseUrl ?? "",
    model: model ?? "",
    apiKey,
  });
  out(`已初始化: ${paths.configFile}\n`);
  out(`默认工作目录: ${paths.workspaceDir}\n`);
  out("下一步: hips serve（或直接 hips run \"任务\" 自动拉起服务）\n");
  return 0;
}

export async function commandServe(home: string, args: string[]): Promise<number> {
  const { values, flags } = parseOptions(args, ["port"]);
  if (flags.has("help")) {
    out(`${USAGE.serve}\n`);
    return 0;
  }
  let port: number | undefined;
  if (values.port !== undefined) {
    port = Number(values.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new CliError("端口必须是 1 到 65535 之间的整数");
    }
  }
  const { runService } = await import("../service/main.js");
  await runService({ home, port, print: true });
  return 0;
}

interface TurnRequest {
  clientId: string;
  text: string;
  delivery: Delivery;
}

interface TurnResult {
  outcome: "completed" | "canceled" | "failed" | "blocked" | "incomplete";
  cursor: number;
}

const MAX_RECONNECT_ATTEMPTS = 20;
const RECONNECT_BASE_DELAY_MS = 200;
const RECONNECT_MAX_DELAY_MS = 800;

async function executeTurn(
  client: LocalServiceClient,
  sessionId: string,
  request: TurnRequest,
  options: {
    after: number;
    signal?: AbortSignal;
    refreshClient?: () => Promise<LocalServiceClient | null>;
  },
): Promise<TurnResult> {
  let activeClient = client;
  const receipt: MessageReceipt = await activeClient.submitMessage(sessionId, {
    clientId: request.clientId,
    text: request.text,
    delivery: request.delivery,
  });
  let cursor = options.after;
  let targetTurnId: string | null = null;
  let currentStepKey: string | null = null;
  let printedStepText = "";
  let printedAnyText = false;
  let lastOutputChar = "\n";
  let reconnectAttempts = 0;
  let reconnecting = false;
  let awaitingStepResync = false;
  const writeStdout = (text: string): void => {
    if (!text) return;
    out(text);
    printedAnyText = true;
    lastOutputChar = text[text.length - 1] ?? lastOutputChar;
  };
  const finishLine = (): void => {
    if (printedAnyText && lastOutputChar !== "\n") {
      out("\n");
      lastOutputChar = "\n";
    }
  };

  while (true) {
    try {
      for await (const event of activeClient.streamEvents(sessionId, {
        after: cursor,
        signal: options.signal,
      })) {
        if (event.cursor) {
          const parsed = Number.parseInt(event.cursor, 10);
          if (Number.isFinite(parsed) && parsed > cursor) cursor = parsed;
        }
        const data = event.data;
        if (event.type === "turn.started") {
          const trigger =
            typeof data.trigger_message_id === "string" ? data.trigger_message_id : null;
          const turnId =
            typeof event.turn_id === "string"
              ? event.turn_id
              : typeof data.turn_id === "string"
                ? data.turn_id
                : null;
          if (turnId && trigger === receipt.message_id) targetTurnId = turnId;
          continue;
        }
        if (event.type === "input.consumed") {
          const messageId = typeof data.message_id === "string" ? data.message_id : null;
          const turnId =
            typeof event.turn_id === "string"
              ? event.turn_id
              : typeof data.turn_id === "string"
                ? data.turn_id
                : null;
          if (turnId && messageId === receipt.message_id) targetTurnId = turnId;
          continue;
        }
        if (event.type === "message.accepted") continue;
        if (!targetTurnId) continue;
        if (event.turn_id && event.turn_id !== targetTurnId) continue;
        switch (event.type) {
          case "model.delta": {
            if (awaitingStepResync) break;
            const step = typeof data.step === "number" ? data.step : 0;
            const attempt = typeof data.attempt === "number" ? data.attempt : 0;
            const key = `${step}:${attempt}`;
            if (key !== currentStepKey) {
              currentStepKey = key;
              printedStepText = "";
            }
            if (typeof data.text === "string" && data.text.length > 0) {
              writeStdout(data.text);
              printedStepText += data.text;
            }
            break;
          }
          case "model.committed": {
            const text = typeof data.text === "string" ? data.text : "";
            if (text) {
              if (printedStepText.length === 0) {
                writeStdout(text);
              } else if (text.startsWith(printedStepText)) {
                writeStdout(text.slice(printedStepText.length));
              } else if (!printedStepText.startsWith(text)) {
                writeStdout(text);
              }
            }
            currentStepKey = null;
            printedStepText = "";
            awaitingStepResync = false;
            break;
          }
          case "tool.call": {
            const name = typeof data.name === "string" ? data.name : "?";
            const args = data.args === undefined ? "" : JSON.stringify(data.args);
            err(`[工具] ${name} ${oneLine(args, 160)}\n`);
            break;
          }
          case "tool.result": {
            const ok = data.ok === true;
            const code = typeof data.code === "string" ? data.code : "";
            const preview = typeof data.preview === "string" ? data.preview : "";
            err(
              `[工具结果] ${ok ? "ok" : "fail"}${code ? ` ${code}` : ""} ${oneLine(preview, 160)}\n`,
            );
            break;
          }
          case "turn.blocked": {
            const code = typeof data.code === "string" ? data.code : "blocked";
            const message = typeof data.message === "string" ? data.message : "";
            err(`[阻塞] ${code}: ${message}\n`);
            finishLine();
            return { outcome: "blocked", cursor };
          }
          case "turn.ended": {
            const endRaw = data.end;
            const end =
              endRaw && typeof endRaw === "object" ? (endRaw as Record<string, unknown>) : {};
            const status = typeof end.status === "string" ? end.status : "failed";
            if (status === "completed") {
              const finalText = typeof end.text === "string" ? end.text : "";
              if (finalText && !printedAnyText) writeStdout(finalText);
              finishLine();
              return { outcome: "completed", cursor };
            }
            if (status === "canceled") {
              finishLine();
              err("[已取消]\n");
              return { outcome: "canceled", cursor };
            }
            const code = typeof end.code === "string" ? end.code : "error";
            const message = typeof end.message === "string" ? end.message : "";
            if (typeof end.text === "string" && end.text && !printedAnyText) writeStdout(end.text);
            finishLine();
            err(`[失败] ${code}: ${message}\n`);
            return { outcome: "failed", cursor };
          }
          default:
            break;
        }
      }
    } catch (error) {
      if (options.signal?.aborted) {
        finishLine();
        return { outcome: "canceled", cursor };
      }
      reconnectAttempts += 1;
      if (reconnectAttempts > MAX_RECONNECT_ATTEMPTS) {
        finishLine();
        err(`[事件流中断] ${error instanceof Error ? error.message : String(error)}\n`);
        return { outcome: "incomplete", cursor };
      }
      awaitingStepResync = true;
      if (!reconnecting) {
        reconnecting = true;
        err("[事件流中断，按游标重连…]\n");
      }
      await delay(Math.min(RECONNECT_BASE_DELAY_MS * reconnectAttempts, RECONNECT_MAX_DELAY_MS));
      if (options.refreshClient) {
        try {
          const next = await options.refreshClient();
          if (next) activeClient = next;
        } catch {
          // Keep the current client and retry.
        }
      }
      continue;
    }
    if (options.signal?.aborted) {
      finishLine();
      return { outcome: "canceled", cursor };
    }
    reconnectAttempts += 1;
    if (reconnectAttempts > MAX_RECONNECT_ATTEMPTS) {
      finishLine();
      err("[事件流中断且重连超时]\n");
      return { outcome: "incomplete", cursor };
    }
    if (!reconnecting) {
      reconnecting = true;
      err("[事件流中断，按游标重连…]\n");
    }
    awaitingStepResync = true;
    await delay(RECONNECT_BASE_DELAY_MS);
    if (options.refreshClient) {
      try {
        const next = await options.refreshClient();
        if (next) activeClient = next;
      } catch {
        // Keep the current client and retry.
      }
    }
  }
}

async function waitForIdle(
  client: LocalServiceClient,
  sessionId: string,
  timeoutMs: number,
): Promise<SessionSnapshot> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const detail = await client.getSession(sessionId);
    if (!detail.snapshot) throw new CliError("hibo Host 不可用，无法读取会话状态");
    if (detail.status === "blocked" || detail.snapshot.blocked) {
      throw new CliError("会话处于阻塞状态，无法继续提交");
    }
    if (!isBusySnapshot(detail.snapshot)) return detail.snapshot;
    if (Date.now() >= deadline) throw new CliError("会话正忙，等待空闲超时");
    await delay(150);
  }
}

async function syncCursor(
  client: LocalServiceClient,
  sessionId: string,
  snapshot: SessionSnapshot,
): Promise<number> {
  const batch = await client.getEvents(sessionId, snapshot.next_seq);
  const next = Number.parseInt(batch.nextCursor, 10);
  return Number.isFinite(next) ? Math.max(snapshot.next_seq, next) : snapshot.next_seq;
}

async function readIdleCursorForExisting(
  client: LocalServiceClient,
  sessionId: string,
): Promise<{ session: SessionMeta; cursor: number }> {
  const detail = await client.getSession(sessionId);
  if (!detail.snapshot) throw new CliError("hibo Host 不可用，无法读取会话状态");
  if (isBusySnapshot(detail.snapshot)) {
    if (detail.status === "blocked" || detail.snapshot.blocked) {
      throw new CliError("会话处于阻塞状态，无法提交新消息");
    }
    throw new CliError("会话正忙，请先等待或取消当前 Turn");
  }
  return {
    session: detail.session,
    cursor: await syncCursor(client, sessionId, detail.snapshot),
  };
}

function exitCodeForOutcome(outcome: TurnResult["outcome"]): number {
  if (outcome === "completed") return 0;
  if (outcome === "canceled") return 130;
  return 1;
}

export async function commandRun(home: string, args: string[]): Promise<number> {
  const parsed = parseOptions(args, ["session", "cwd", "delivery"]);
  if (parsed.flags.has("help")) {
    out(`${USAGE.run}\n`);
    return 0;
  }
  const deliveryRaw = parsed.values.delivery ?? "steer";
  if (!(DELIVERIES as readonly string[]).includes(deliveryRaw)) {
    throw new CliError(`delivery 必须是 ${DELIVERIES.join("、")}`);
  }
  const text = parsed.positionals.join(" ").trim();
  if (!text) throw new CliError("缺少任务文本");
  const cwd = path.resolve(process.cwd(), parsed.values.cwd ?? ".");
  const client = await ensureService(home);
  let session: SessionMeta;
  let after = 0;
  const sessionId = parsed.values.session?.trim();
  if (sessionId) {
    const existing = await readIdleCursorForExisting(client, sessionId);
    session = existing.session;
    after = existing.cursor;
  } else {
    const title = text.replace(/\s+/g, " ").slice(0, 40);
    const created = await client.createSession({ title, cwd });
    session = created.session;
  }

  const controller = new AbortController();
  let interrupted = false;
  const onSigint = (): void => {
    interrupted = true;
    controller.abort();
    void client.cancelSession(session.id).catch(() => undefined);
  };
  process.once("SIGINT", onSigint);
  try {
    const result = await executeTurn(
      client,
      session.id,
      { clientId: randomUUID(), text, delivery: deliveryRaw as Delivery },
      {
        after,
        signal: controller.signal,
        refreshClient: () => findRunningService(home),
      },
    );
    if (interrupted) return 130;
    return exitCodeForOutcome(result.outcome);
  } finally {
    process.off("SIGINT", onSigint);
  }
}

export async function commandChat(home: string, args: string[]): Promise<number> {
  const parsed = parseOptions(args, ["session", "cwd"]);
  if (parsed.flags.has("help")) {
    out(`${USAGE.chat}\n`);
    return 0;
  }
  const cwd = path.resolve(process.cwd(), parsed.values.cwd ?? ".");
  let client = await ensureService(home);
  let session: SessionMeta;
  const requestedSession = parsed.values.session?.trim();
  if (requestedSession) {
    const detail = await client.getSession(requestedSession);
    if (!detail.snapshot) throw new CliError("hibo Host 不可用，无法读取会话状态");
    session = detail.session;
  } else {
    const created = await client.createSession({ title: "终端会话", cwd });
    session = created.session;
  }
  err(`会话 ${session.id}（${session.title}）\n`);

  const rl = createInterface({
    input: process.stdin,
    output: process.stderr,
    terminal: Boolean(process.stdin.isTTY),
  });
  let activeController: AbortController | null = null;
  let interruptedExit = false;
  let streamFailed = false;
  rl.on("SIGINT", () => {
    if (activeController) {
      activeController.abort();
      void client.cancelSession(session.id).catch(() => undefined);
    } else {
      interruptedExit = true;
      rl.close();
    }
  });

  try {
    while (true) {
      let line: string;
      try {
        line = await rl.question("> ");
      } catch {
        break;
      }
      const text = line.trim();
      if (!text) continue;
      if (text === "/exit" || text === "/quit") break;
      try {
        const snapshot = await waitForIdle(client, session.id, 10_000);
        if (interruptedExit) break;
        const cursor = await syncCursor(client, session.id, snapshot);
        if (interruptedExit) break;
        const controller = new AbortController();
        activeController = controller;
        try {
          const result = await executeTurn(
            client,
            session.id,
            { clientId: randomUUID(), text, delivery: "steer" },
            {
              after: cursor,
              signal: controller.signal,
              refreshClient: async () => {
                const next = await findRunningService(home);
                if (next) client = next;
                return next;
              },
            },
          );
          if (result.outcome === "incomplete") {
            streamFailed = true;
            break;
          }
          if (controller.signal.aborted) {
            err("[已中断当前 Turn]\n");
            await waitForIdle(client, session.id, 5_000).catch(() => null);
          }
        } finally {
          activeController = null;
        }
      } catch (error) {
        if (!interruptedExit) {
          err(`错误: ${error instanceof Error ? error.message : String(error)}\n`);
        }
      }
    }
  } finally {
    rl.close();
  }
  if (interruptedExit) return 130;
  return streamFailed ? 1 : 0;
}

export async function commandSessions(home: string, args: string[]): Promise<number> {
  const { flags } = parseOptions(args, []);
  if (flags.has("help")) {
    out(`${USAGE.sessions}\n`);
    return 0;
  }
  const client = await ensureService(home);
  const { sessions } = await client.listSessions();
  if (sessions.length === 0) {
    out("暂无会话\n");
    return 0;
  }
  const header = ["ID", "状态", "标题", "工作目录", "更新时间"];
  const rows = sessions.map((item: SessionSummary) => [
    item.session.id,
    item.status,
    item.session.title,
    item.session.workingDirectory,
    item.session.updatedAt,
  ]);
  const widths = header.map((title, index) =>
    Math.max(displayWidth(title), ...rows.map((row) => displayWidth(row[index] ?? ""))),
  );
  const formatRow = (cells: string[]): string =>
    cells.map((cell, index) => padCell(cell, widths[index] ?? 0)).join("  ");
  out(`${formatRow(header).trimEnd()}\n`);
  for (const row of rows) out(`${formatRow(row).trimEnd()}\n`);
  return 0;
}

export async function commandWorkspace(home: string, args: string[]): Promise<number> {
  const subcommand = args[0];
  const rest = args.slice(1);
  if (!subcommand || subcommand === "--help" || subcommand === "-h") {
    out(`${USAGE.workspace}\n`);
    return 0;
  }
  if (subcommand === "list") {
    const { flags } = parseOptions(rest, []);
    if (flags.has("help")) {
      out(`${USAGE.workspace}\n`);
      return 0;
    }
    const client = await ensureService(home);
    const { workspaces } = await client.listWorkspaces();
    if (workspaces.length === 0) {
      out("暂无工作区\n");
      return 0;
    }
    printTable(
      ["ID", "名称", "路径"],
      workspaces.map((item) => [item.id, workspaceLabel(item), item.path]),
    );
    return 0;
  }
  if (subcommand === "create") {
    const parsed = parseOptions(rest, ["path", "name"]);
    if (parsed.flags.has("help")) {
      out(`${USAGE.workspace}\n`);
      return 0;
    }
    const workspacePath = parsed.values.path?.trim();
    if (!workspacePath) throw new CliError("缺少 --path");
    const client = await ensureService(home);
    const { workspace } = await client.createWorkspace({
      path: path.resolve(process.cwd(), workspacePath),
      name: parsed.values.name,
    });
    out(`已创建工作区 ${workspace.id} ${workspaceLabel(workspace)} ${workspace.path}\n`);
    return 0;
  }
  if (subcommand === "rename") {
    const parsed = parseOptions(rest, ["name"]);
    if (parsed.flags.has("help")) {
      out(`${USAGE.workspace}\n`);
      return 0;
    }
    const id = parsed.positionals[0]?.trim();
    if (!id) throw new CliError("缺少工作区 ID");
    if (parsed.values.name === undefined) throw new CliError("缺少 --name");
    const client = await ensureService(home);
    const { workspace } = await client.updateWorkspace(id, { name: parsed.values.name });
    out(`已重命名工作区 ${workspace.id} ${workspaceLabel(workspace)}\n`);
    return 0;
  }
  if (subcommand === "set-path") {
    const parsed = parseOptions(rest, ["path"]);
    if (parsed.flags.has("help")) {
      out(`${USAGE.workspace}\n`);
      return 0;
    }
    const id = parsed.positionals[0]?.trim();
    if (!id) throw new CliError("缺少工作区 ID");
    const workspacePath = parsed.values.path?.trim();
    if (!workspacePath) throw new CliError("缺少 --path");
    const client = await ensureService(home);
    const { workspace } = await client.updateWorkspace(id, {
      path: path.resolve(process.cwd(), workspacePath),
    });
    out(`已修改工作区路径 ${workspace.id} ${workspace.path}\n`);
    return 0;
  }
  if (subcommand === "delete") {
    const parsed = parseOptions(rest, []);
    if (parsed.flags.has("help")) {
      out(`${USAGE.workspace}\n`);
      return 0;
    }
    const id = parsed.positionals[0]?.trim();
    if (!id) throw new CliError("缺少工作区 ID");
    const client = await ensureService(home);
    await client.deleteWorkspace(id);
    out(`已删除工作区 ${id}\n`);
    return 0;
  }
  if (subcommand === "sessions") {
    const parsed = parseOptions(rest, []);
    if (parsed.flags.has("help")) {
      out(`${USAGE.workspace}\n`);
      return 0;
    }
    const id = parsed.positionals[0]?.trim();
    if (!id) throw new CliError("缺少工作区 ID");
    const client = await ensureService(home);
    const { workspaces } = await client.listWorkspaces();
    if (!workspaces.some((item) => item.id === id)) {
      throw new CliError(`工作区不存在: ${id}`);
    }
    const { sessions } = await client.listSessions();
    const rows = sessions.filter((item) => item.session.workspaceId === id);
    if (rows.length === 0) {
      out("暂无会话\n");
      return 0;
    }
    printTable(
      ["ID", "状态", "归档", "标题", "更新时间"],
      rows.map((item) => [
        item.session.id,
        item.status,
        item.session.archived ? "是" : "否",
        item.session.title,
        item.session.updatedAt,
      ]),
    );
    return 0;
  }
  throw new CliError(`未知 workspace 子命令: ${subcommand}\n${USAGE.workspace}`);
}

export async function commandSession(home: string, args: string[]): Promise<number> {
  const subcommand = args[0];
  const rest = args.slice(1);
  if (!subcommand || subcommand === "--help" || subcommand === "-h") {
    out(`${USAGE.session}\n`);
    return 0;
  }
  if (subcommand === "create") {
    const parsed = parseOptions(rest, ["workspace", "title"]);
    if (parsed.flags.has("help")) {
      out(`${USAGE.session}\n`);
      return 0;
    }
    const workspaceId = parsed.values.workspace?.trim();
    if (!workspaceId) throw new CliError("缺少 --workspace");
    const client = await ensureService(home);
    const { session } = await client.createSession({
      workspaceId,
      title: parsed.values.title,
    });
    out(`已创建会话 ${session.id} ${session.title}\n`);
    return 0;
  }
  if (subcommand === "rename") {
    const parsed = parseOptions(rest, []);
    if (parsed.flags.has("help")) {
      out(`${USAGE.session}\n`);
      return 0;
    }
    const id = parsed.positionals[0]?.trim();
    const title = parsed.positionals.slice(1).join(" ").trim();
    if (!id) throw new CliError("缺少会话 ID");
    if (!title) throw new CliError("缺少新标题");
    const client = await ensureService(home);
    const { session } = await client.updateSession(id, { title });
    out(`已重命名会话 ${session.id} ${session.title}\n`);
    return 0;
  }
  if (subcommand === "archive" || subcommand === "unarchive") {
    const parsed = parseOptions(rest, []);
    if (parsed.flags.has("help")) {
      out(`${USAGE.session}\n`);
      return 0;
    }
    const id = parsed.positionals[0]?.trim();
    if (!id) throw new CliError("缺少会话 ID");
    const archived = subcommand === "archive";
    const client = await ensureService(home);
    const { session } = await client.updateSession(id, { archived });
    out(`${archived ? "已归档" : "已取消归档"}会话 ${session.id}\n`);
    return 0;
  }
  if (subcommand === "delete") {
    const parsed = parseOptions(rest, []);
    if (parsed.flags.has("help")) {
      out(`${USAGE.session}\n`);
      return 0;
    }
    const id = parsed.positionals[0]?.trim();
    if (!id) throw new CliError("缺少会话 ID");
    const client = await ensureService(home);
    await client.deleteSession(id);
    out(`已删除会话 ${id}\n`);
    return 0;
  }
  throw new CliError(`未知 session 子命令: ${subcommand}\n${USAGE.session}`);
}

export async function commandRestart(home: string, args: string[]): Promise<number> {
  const { flags } = parseOptions(args, []);
  if (flags.has("help")) {
    out(`${USAGE.restart}\n`);
    return 0;
  }
  const client = await ensureService(home);
  const info: ServiceInfo = await client.restartHost();
  if (info.host.status === "running") {
    out(
      `hibo Host 已重启：模型 ${info.host.model ?? "unknown"}，版本 ${info.host.version ?? "unknown"}\n`,
    );
    return 0;
  }
  err(`hibo Host 重启后不可用: ${info.host.message}\n`);
  return 1;
}

export async function commandStop(home: string, args: string[]): Promise<number> {
  const { flags } = parseOptions(args, []);
  if (flags.has("help")) {
    out(`${USAGE.stop}\n`);
    return 0;
  }
  let client = await findRunningService(home);
  if (!client) client = await waitForStartingService(home);
  if (!client) {
    out("本地服务未运行\n");
    return 0;
  }
  await client.stopService();
  out("本地服务已停止\n");
  return 0;
}
