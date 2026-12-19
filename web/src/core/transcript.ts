import type { BlockedInfo, TurnEvent } from "../types.ts";
import { stripWorkingDirectoryPrefix } from "./format.ts";

export interface ToolEntry {
  callId: string;
  name: string;
  args: unknown;
  step: number | null;
  state: "running" | "ok" | "fail";
  ok: boolean | null;
  code: string | null;
  preview: string | null;
}

export interface TurnEnd {
  status: "completed" | "canceled" | "failed";
  reason: string | null;
  code: string | null;
  message: string | null;
  text: string;
}

export interface TurnEntry {
  kind: "turn";
  turnId: string;
  triggerMessageId: string | null;
  startedAt: string | null;
  status: "running" | "blocked" | "completed" | "canceled" | "failed" | "idle";
  tools: ToolEntry[];
  texts: Record<string, string>;
  streaming: { step: number; attempt: number; text: string } | null;
  blocked: BlockedInfo | null;
  end: TurnEnd | null;
}

export interface UserEntry {
  kind: "user";
  messageId: string;
  text: string;
  attachments: unknown[];
  ts: string | null;
}

export type TranscriptEntry = UserEntry | TurnEntry;

export interface Transcript {
  entries: TranscriptEntry[];
}

export function createTranscript(): Transcript {
  return { entries: [] };
}

function findTurn(transcript: Transcript, turnId: string | null): TurnEntry | null {
  if (!turnId) return null;
  return transcript.entries.find(
    (entry): entry is TurnEntry => entry.kind === "turn" && entry.turnId === turnId,
  ) ?? null;
}

function ensureTurn(
  transcript: Transcript,
  turnId: string,
  timestamp: string | null,
): TurnEntry {
  let turn = findTurn(transcript, turnId);
  if (!turn) {
    turn = {
      kind: "turn",
      turnId,
      triggerMessageId: null,
      startedAt: timestamp,
      status: "running",
      tools: [],
      texts: {},
      streaming: null,
      blocked: null,
      end: null,
    };
    transcript.entries.push(turn);
  }
  return turn;
}

function markTurnActive(turn: TurnEntry): void {
  if (turn.end) return;
  turn.status = "running";
  turn.blocked = null;
}

function turnIdOf(event: TurnEvent): string | null {
  const data = event.data ?? {};
  if (typeof data.turn_id === "string") return data.turn_id;
  return typeof event.turn_id === "string" ? event.turn_id : null;
}

function applyUserMessage(transcript: Transcript, event: TurnEvent): void {
  const data = event.data ?? {};
  const messageId = data.message_id;
  if (typeof messageId !== "string") return;
  const exists = transcript.entries.some(
    (entry) => entry.kind === "user" && entry.messageId === messageId,
  );
  if (exists) return;
  const entry: UserEntry = {
    kind: "user",
    messageId,
    text: stripWorkingDirectoryPrefix(typeof data.text === "string" ? data.text : ""),
    attachments: Array.isArray(data.attachments) ? data.attachments : [],
    ts: event.ts ?? null,
  };
  const turnIndex = transcript.entries.findIndex(
    (item) => item.kind === "turn" && item.triggerMessageId === messageId,
  );
  if (turnIndex >= 0) transcript.entries.splice(turnIndex, 0, entry);
  else transcript.entries.push(entry);
}

function applyToolCall(turn: TurnEntry, data: Record<string, unknown>): void {
  const callId = typeof data.call_id === "string" ? data.call_id : null;
  if (!callId) return;
  const existing = turn.tools.find((item) => item.callId === callId);
  if (!existing) {
    turn.tools.push({
      callId,
      name: typeof data.name === "string" ? data.name : "tool",
      args: data.args ?? null,
      step: typeof data.step === "number" ? data.step : null,
      state: "running",
      ok: null,
      code: null,
      preview: null,
    });
  } else {
    if (typeof data.name === "string") existing.name = data.name;
    if (data.args !== undefined) existing.args = data.args;
    if (typeof data.step === "number") existing.step = data.step;
  }
}

function applyToolResult(turn: TurnEntry, data: Record<string, unknown>): void {
  const callId = typeof data.call_id === "string" ? data.call_id : null;
  if (!callId) return;
  let tool = turn.tools.find((item) => item.callId === callId);
  if (!tool) {
    tool = {
      callId,
      name: typeof data.name === "string" ? data.name : "tool",
      args: null,
      step: typeof data.step === "number" ? data.step : null,
      state: "running",
      ok: null,
      code: null,
      preview: null,
    };
    turn.tools.push(tool);
  }
  tool.ok = data.ok === true;
  tool.code = typeof data.code === "string" ? data.code : null;
  tool.preview = typeof data.preview === "string" ? data.preview : "";
  tool.state = tool.ok ? "ok" : "fail";
}

export function applyTranscriptEvent(transcript: Transcript, event: TurnEvent): void {
  if (!event || typeof event.type !== "string") return;
  const data = event.data ?? {};
  switch (event.type) {
    case "message.accepted":
      applyUserMessage(transcript, event);
      return;
    case "turn.started": {
      const turnId = turnIdOf(event);
      if (!turnId) return;
      const turn = ensureTurn(transcript, turnId, event.ts ?? null);
      if (typeof data.trigger_message_id === "string" && !turn.triggerMessageId) {
        turn.triggerMessageId = data.trigger_message_id;
      }
      markTurnActive(turn);
      return;
    }
    case "model.committed": {
      const turnId = turnIdOf(event);
      if (!turnId) return;
      const turn = ensureTurn(transcript, turnId, event.ts ?? null);
      markTurnActive(turn);
      const step = Number(data.step);
      const key = Number.isFinite(step) ? String(step) : "0";
      const text = typeof data.text === "string" ? data.text : "";
      if (text) turn.texts[key] = text;
      turn.streaming = null;
      return;
    }
    case "model.delta": {
      const turnId = turnIdOf(event);
      if (!turnId) return;
      const turn = ensureTurn(transcript, turnId, event.ts ?? null);
      if (turn.end) return;
      markTurnActive(turn);
      const step = Number(data.step ?? 0);
      const attempt = Number(data.attempt ?? 1);
      const piece = typeof data.text === "string" ? data.text : "";
      if (!piece) return;
      if (turn.streaming && turn.streaming.step === step && turn.streaming.attempt === attempt) {
        turn.streaming.text += piece;
      } else {
        turn.streaming = { step, attempt, text: piece };
      }
      return;
    }
    case "tool.call": {
      const turnId = turnIdOf(event);
      if (!turnId) return;
      const turn = ensureTurn(transcript, turnId, event.ts ?? null);
      markTurnActive(turn);
      applyToolCall(turn, data);
      return;
    }
    case "tool.result": {
      const turnId = turnIdOf(event);
      if (!turnId) return;
      const turn = ensureTurn(transcript, turnId, event.ts ?? null);
      markTurnActive(turn);
      applyToolResult(turn, data);
      return;
    }
    case "turn.blocked": {
      const turnId = turnIdOf(event);
      if (!turnId) return;
      const turn = ensureTurn(transcript, turnId, event.ts ?? null);
      turn.status = "blocked";
      turn.blocked = {
        code: typeof data.code === "string" ? data.code : "blocked",
        message: typeof data.message === "string" ? data.message : "",
        retryable: data.retryable !== false,
      };
      turn.streaming = null;
      return;
    }
    case "turn.ended": {
      const turnId = turnIdOf(event);
      if (!turnId) return;
      const turn = ensureTurn(transcript, turnId, event.ts ?? null);
      const end = data.end && typeof data.end === "object" ? (data.end as Record<string, unknown>) : {};
      const status =
        end.status === "canceled" || end.status === "failed" ? end.status : "completed";
      turn.status = status;
      turn.end = {
        status,
        reason: typeof end.reason === "string" ? end.reason : null,
        code: typeof end.code === "string" ? end.code : null,
        message: typeof end.message === "string" ? end.message : null,
        text: typeof end.text === "string" ? end.text : "",
      };
      turn.blocked = null;
      turn.streaming = null;
      return;
    }
    default:
      return;
  }
}

export function getTurnTexts(turn: TurnEntry): { texts: string[]; streaming: boolean } {
  const committed = Object.keys(turn.texts)
    .map((key) => ({ step: Number(key), text: turn.texts[key] ?? "" }))
    .filter((item) => Number.isFinite(item.step) && item.text)
    .sort((a, b) => a.step - b.step)
    .map((item) => item.text);
  const streaming = turn.streaming?.text ?? "";
  const texts = [...committed];
  if (streaming && texts.at(-1) !== streaming) texts.push(streaming);
  if (
    texts.length === 0 &&
    (turn.status === "completed" || turn.status === "failed") &&
    turn.end?.text
  ) {
    texts.push(turn.end.text);
  }
  return { texts, streaming: Boolean(streaming) };
}

export type TurnBlock =
  | { kind: "text"; step: number; text: string; streaming: boolean }
  | { kind: "tools"; step: number; tools: ToolEntry[] };

export function getTurnBlocks(turn: TurnEntry): TurnBlock[] {
  const textByStep = new Map<number, string>();
  for (const [key, value] of Object.entries(turn.texts)) {
    const step = Number(key);
    if (Number.isFinite(step) && value) textByStep.set(step, value);
  }
  const toolsByStep = new Map<number, ToolEntry[]>();
  for (const tool of turn.tools) {
    const step = tool.step !== null && Number.isFinite(tool.step) ? tool.step : 0;
    const list = toolsByStep.get(step) ?? [];
    list.push(tool);
    toolsByStep.set(step, list);
  }
  const streamingText = turn.streaming?.text ?? "";
  let streamingKey: number | null = null;
  if (streamingText) {
    const step = turn.streaming?.step ?? 0;
    const committed = textByStep.get(step);
    if (committed === undefined) {
      textByStep.set(step, streamingText);
      streamingKey = step;
    } else if (committed === streamingText) {
      streamingKey = step;
    } else {
      const pseudo = Math.max(
        0,
        ...textByStep.keys(),
        ...toolsByStep.keys(),
        step,
      ) + 0.5;
      textByStep.set(pseudo, streamingText);
      streamingKey = pseudo;
    }
  }
  const hasText = [...textByStep.values()].some((value) => value.length > 0) || Boolean(streamingText);
  if (
    !hasText &&
    (turn.status === "completed" || turn.status === "failed") &&
    turn.end?.text
  ) {
    const nextStep =
      Math.max(0, ...textByStep.keys(), ...toolsByStep.keys()) + 1;
    textByStep.set(nextStep, turn.end.text);
  }
  const steps = [...new Set([...textByStep.keys(), ...toolsByStep.keys()])].sort(
    (left, right) => left - right,
  );
  const blocks: TurnBlock[] = [];
  for (const step of steps) {
    const text = textByStep.get(step);
    if (text) {
      blocks.push({
        kind: "text",
        step,
        text,
        streaming: streamingKey !== null && step === streamingKey,
      });
    }
    const tools = toolsByStep.get(step);
    if (tools && tools.length > 0) {
      blocks.push({ kind: "tools", step, tools });
    }
  }
  return blocks;
}

export function getTurnBlockedInfo(transcript: Transcript): BlockedInfo | null {
  for (let index = transcript.entries.length - 1; index >= 0; index -= 1) {
    const entry = transcript.entries[index];
    if (entry && entry.kind === "turn" && entry.status === "blocked" && entry.blocked) {
      return { ...entry.blocked };
    }
  }
  return null;
}

export function getLastBlockedTurn(transcript: Transcript, turnId?: string | null): TurnEntry | null {
  if (turnId) {
    const turn = findTurn(transcript, turnId);
    return turn && turn.status === "blocked" && !turn.end ? turn : null;
  }
  for (let index = transcript.entries.length - 1; index >= 0; index -= 1) {
    const entry = transcript.entries[index];
    if (entry && entry.kind === "turn" && entry.status === "blocked" && entry.blocked && !entry.end) {
      return entry;
    }
  }
  return null;
}

export function markBlockedTurnRunning(
  transcript: Transcript,
  turnId?: string | null,
): TurnEntry | null {
  const turn = getLastBlockedTurn(transcript, turnId);
  if (!turn) return null;
  turn.status = "running";
  turn.blocked = null;
  return turn;
}

export function clearStreamingState(transcript: Transcript): void {
  for (const entry of transcript.entries) {
    if (entry.kind === "turn" && !entry.end) entry.streaming = null;
  }
}
