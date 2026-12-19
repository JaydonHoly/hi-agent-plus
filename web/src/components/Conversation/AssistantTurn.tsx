import { useEffect, useRef, useState } from "react";
import {
  Message,
  MessageAction,
  MessageActions,
  MessageContent,
} from "@/components/ai-elements/message";
import { Shimmer } from "@/components/ai-elements/shimmer";
import { Spinner } from "@/components/ui/spinner";
import { CheckIcon, CopyIcon } from "lucide-react";
import { getTurnBlocks, type TurnEntry } from "../../core/transcript.ts";
import { Markdown } from "./Markdown.tsx";
import { ToolPanel } from "./ToolPanel.tsx";

function formatElapsed(milliseconds: number): string {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function TurnRunningStatus({ startedAt }: { startedAt: string | null }) {
  const fallbackStart = useRef(Date.now());
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  const parsed = startedAt ? Date.parse(startedAt) : Number.NaN;
  const start = Number.isFinite(parsed) ? parsed : fallbackStart.current;
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground" aria-live="polite">
      <Spinner className="size-3.5" />
      <Shimmer className="font-medium" duration={1.8}>
        执行中
      </Shimmer>
      <span className="tabular-nums">{formatElapsed(now - start)}</span>
    </div>
  );
}

export function AssistantTurn({ turn }: { turn: TurnEntry }) {
  const blocks = getTurnBlocks(turn);
  const [copied, setCopied] = useState(false);
  const fullText = blocks
    .filter((block) => block.kind === "text")
    .map((block) => (block.kind === "text" ? block.text : ""))
    .join("\n\n");
  const failureParts = [turn.end?.code, turn.end?.message].filter(
    (part): part is string => Boolean(part),
  );
  const failureDetail = failureParts.length > 0 ? failureParts.join("：") : turn.end?.reason ?? "";
  const failureText = failureDetail ? `失败：${failureDetail}` : "失败";

  async function copyText() {
    if (!fullText) return;
    try {
      await navigator.clipboard.writeText(fullText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard may be unavailable outside secure contexts.
    }
  }

  return (
    <Message className="gap-2" from="assistant">
      <MessageContent className="w-full max-w-full gap-3">
        {blocks.map((block) =>
          block.kind === "text" ? (
            <div className="text-[14px] leading-6" key={`text-${block.step}`}>
              <Markdown text={block.text} streaming={block.streaming} />
            </div>
          ) : (
            <ToolPanel key={`tools-${block.step}`} tools={block.tools} />
          ),
        )}
        {turn.status === "running" ? <TurnRunningStatus startedAt={turn.startedAt} /> : null}
        {turn.status === "blocked" ? (
          <div className="flex items-center gap-1.5 text-xs text-amber-700">
            <span>已阻塞：{turn.blocked?.code || "blocked"}</span>
          </div>
        ) : null}
        {turn.status === "canceled" ? (
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span>已取消</span>
          </div>
        ) : null}
        {turn.status === "failed" ? (
          <div className="flex items-center gap-1.5 text-xs text-destructive">
            <span>{failureText}</span>
          </div>
        ) : null}
      </MessageContent>
      {turn.status === "completed" && fullText ? (
        <MessageActions>
          <MessageAction
            label={copied ? "已复制" : "复制"}
            onClick={copyText}
            tooltip={copied ? "已复制" : "复制回复"}
          >
            {copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
          </MessageAction>
        </MessageActions>
      ) : null}
    </Message>
  );
}
