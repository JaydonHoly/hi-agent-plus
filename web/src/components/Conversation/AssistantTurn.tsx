import { getTurnTexts, type TurnEntry } from "../../core/transcript.ts";
import { Icon } from "../Icons.tsx";
import { Markdown } from "./Markdown.tsx";
import { ToolPanel } from "./ToolPanel.tsx";

export function AssistantTurn({ turn }: { turn: TurnEntry }) {
  const { texts, streaming } = getTurnTexts(turn);
  const failureParts = [turn.end?.code, turn.end?.message].filter(
    (part): part is string => Boolean(part),
  );
  const failureDetail = failureParts.length > 0 ? failureParts.join("：") : turn.end?.reason ?? "";
  const failureText = failureDetail ? `失败：${failureDetail}` : "失败";
  return (
    <div className="message assistant">
      <img className="assistant-avatar" src="/hibo-icon.png" alt="" />
      <div className="assistant-body">
        {turn.tools.length > 0 ? <ToolPanel turn={turn} /> : null}
        {turn.status === "running" || streaming ? (
          <div className="stream-dot">
            <span className="spinner-dot" />
          </div>
        ) : null}
        {texts.length > 0 ? (
          <div className="assistant-text">
            {texts.map((text, index) => (
              <div className="assistant-text-block" key={index}>
                <Markdown text={text} />
                {streaming && index === texts.length - 1 ? <span className="caret" /> : null}
              </div>
            ))}
          </div>
        ) : null}
        {turn.status === "blocked" ? (
          <div
            className="turn-note blocked"
            title={turn.blocked?.message || turn.blocked?.code || "等待处理"}
          >
            <Icon name="alert" />
            <span>{`已阻塞：${turn.blocked?.code || "blocked"}`}</span>
          </div>
        ) : null}
        {turn.status === "canceled" ? (
          <div className="turn-note">
            <Icon name="close" />
            <span>已取消</span>
          </div>
        ) : null}
        {turn.status === "failed" ? (
          <div className="turn-note failed" title={failureText}>
            <Icon name="alert" />
            <span>{failureText}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}
