import type { Transcript as TranscriptModel } from "../../core/transcript.ts";
import { AssistantTurn } from "./AssistantTurn.tsx";
import { EmptyState } from "./EmptyState.tsx";
import { UserMessage } from "./UserMessage.tsx";

function TranscriptSkeleton() {
  return (
    <div className="flex animate-pulse flex-col gap-6 py-4" aria-busy="true" aria-label="正在刷新会话">
      <div className="ml-auto h-12 w-64 rounded-lg bg-muted" />
      <div className="flex gap-3">
        <div className="mt-1 size-6 shrink-0 rounded-full bg-muted" />
        <div className="flex w-full flex-col gap-3">
          <div className="h-4 w-11/12 rounded bg-muted" />
          <div className="h-4 w-full rounded bg-muted" />
          <div className="h-4 w-2/3 rounded bg-muted" />
        </div>
      </div>
      <div className="ml-auto h-10 w-48 rounded-lg bg-muted" />
      <div className="flex gap-3">
        <div className="mt-1 size-6 shrink-0 rounded-full bg-muted" />
        <div className="flex w-full flex-col gap-3">
          <div className="h-4 w-10/12 rounded bg-muted" />
          <div className="h-4 w-3/4 rounded bg-muted" />
        </div>
      </div>
    </div>
  );
}

export function Transcript({
  transcript,
  loading,
  loadingOlder,
  onOpenAttachment,
  loadAttachment,
}: {
  transcript: TranscriptModel;
  loading: boolean;
  loadingOlder: boolean;
  onOpenAttachment: (artifact: string) => void;
  loadAttachment: (artifact: string) => Promise<Blob>;
}) {
  if (loading) return <TranscriptSkeleton />;
  if (transcript.entries.length === 0) return <EmptyState />;
  return (
    <>
      {loadingOlder ? (
        <div className="flex animate-pulse flex-col gap-2 pb-1" aria-busy="true" aria-label="正在加载历史消息">
          <div className="h-3 w-1/3 rounded bg-muted" />
          <div className="h-3 w-3/5 rounded bg-muted" />
        </div>
      ) : null}
      {transcript.entries.map((entry) =>
        entry.kind === "user" ? (
          <UserMessage
            key={`u-${entry.messageId}`}
            entry={entry}
            onOpenAttachment={onOpenAttachment}
            loadAttachment={loadAttachment}
          />
        ) : (
          <AssistantTurn key={`t-${entry.turnId}`} turn={entry} />
        ),
      )}
    </>
  );
}
