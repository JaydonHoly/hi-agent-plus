import type { TurnEvent } from "./protocol.js";

export function parseSseFrame(frame: string): TurnEvent | null {
  const dataLines: string[] = [];
  for (const rawLine of frame.split(/\r?\n/)) {
    if (!rawLine || rawLine.startsWith(":")) continue;
    const colon = rawLine.indexOf(":");
    const field = colon >= 0 ? rawLine.slice(0, colon) : rawLine;
    if (field !== "data") continue;
    const rawValue = colon >= 0 ? rawLine.slice(colon + 1) : "";
    dataLines.push(rawValue.startsWith(" ") ? rawValue.slice(1) : rawValue);
  }
  if (dataLines.length === 0) return null;
  try {
    const value: unknown = JSON.parse(dataLines.join("\n"));
    if (value && typeof value === "object" && typeof (value as TurnEvent).type === "string") {
      return value as TurnEvent;
    }
    return null;
  } catch {
    return null;
  }
}

export async function* readSseEvents(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<TurnEvent, void, unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const separator = /\r?\n\r?\n/;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let match: RegExpExecArray | null;
      while ((match = separator.exec(buffer)) !== null) {
        const frame = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        const event = parseSseFrame(frame);
        if (event) yield event;
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Ignore cancel failure after an aborted stream.
    }
  }
}
