import { useLayoutEffect, useRef } from "react";
import type { Transcript as TranscriptModel } from "../../core/transcript.ts";
import type { BlockedInfo, SessionStatus } from "../../types.ts";
import { Banners } from "./Banners.tsx";
import { ChatHeader } from "./ChatHeader.tsx";
import { Transcript } from "./Transcript.tsx";

export function Conversation({
  contextKey,
  title,
  cwd,
  status,
  transcript,
  transcriptVersion,
  loading,
  blockedInfo,
  hostAvailable,
  hostMessage,
  restartingHost,
  onRestartHost,
  onCancel,
  onResume,
  onQuickPrompt,
}: {
  contextKey: string;
  title: string;
  cwd: string;
  status: SessionStatus;
  transcript: TranscriptModel;
  transcriptVersion: number;
  loading: boolean;
  blockedInfo: BlockedInfo | null;
  hostAvailable: boolean;
  hostMessage: string;
  restartingHost: boolean;
  onRestartHost: () => void;
  onCancel: () => void;
  onResume: () => void;
  onQuickPrompt: (text: string) => void;
}) {
  const scrollRef = useRef<HTMLElement | null>(null);
  const nearBottomRef = useRef(true);
  const lastContextRef = useRef<string | null>(null);
  const lastVersionRef = useRef(transcriptVersion);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const contextChanged = lastContextRef.current !== contextKey;
    lastContextRef.current = contextKey;
    if (contextChanged) {
      nearBottomRef.current = true;
      element.scrollTop = element.scrollHeight;
      lastVersionRef.current = transcriptVersion;
      return;
    }
    if (nearBottomRef.current || transcriptVersion !== lastVersionRef.current) {
      if (nearBottomRef.current) element.scrollTop = element.scrollHeight;
    }
    lastVersionRef.current = transcriptVersion;
  }, [contextKey, transcriptVersion, loading]);

  return (
    <>
      <ChatHeader title={title} cwd={cwd} status={status} />
      <section
        className="chat-scroll"
        id="chat-scroll"
        aria-label="对话"
        ref={scrollRef}
        onScroll={(event) => {
          const element = event.currentTarget;
          nearBottomRef.current =
            element.scrollHeight - element.clientHeight - element.scrollTop < 120;
        }}
      >
        <div className="chat-inner" id="transcript">
          <Transcript transcript={transcript} loading={loading} onQuickPrompt={onQuickPrompt} />
        </div>
      </section>
      <Banners
        hostAvailable={hostAvailable}
        hostMessage={hostMessage}
        restartingHost={restartingHost}
        onRestartHost={onRestartHost}
        status={status}
        blockedInfo={blockedInfo}
        onCancel={onCancel}
        onResume={onResume}
      />
    </>
  );
}
