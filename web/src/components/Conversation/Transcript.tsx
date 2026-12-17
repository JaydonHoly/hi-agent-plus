import type { Transcript as TranscriptModel } from "../../core/transcript.ts";
import { AssistantTurn } from "./AssistantTurn.tsx";
import { EmptyState } from "./EmptyState.tsx";
import { UserMessage } from "./UserMessage.tsx";

export function Transcript({
  transcript,
  loading,
  onQuickPrompt,
}: {
  transcript: TranscriptModel;
  loading: boolean;
  onQuickPrompt: (text: string) => void;
}) {
  if (loading) {
    return (
      <div className="loading-state">
        <span className="spinner-dot" />
        <span>正在加载会话…</span>
      </div>
    );
  }
  if (transcript.entries.length === 0) {
    return <EmptyState onQuickPrompt={onQuickPrompt} />;
  }
  return (
    <>
      {transcript.entries.map((entry) =>
        entry.kind === "user" ? (
          <UserMessage key={`u-${entry.messageId}`} entry={entry} />
        ) : (
          <AssistantTurn key={`t-${entry.turnId}`} turn={entry} />
        ),
      )}
    </>
  );
}
