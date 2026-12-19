import { useEffect, useLayoutEffect, useRef } from "react";
import type { Transcript as TranscriptModel } from "../../core/transcript.ts";
import type { BlockedInfo, SessionStatus } from "../../types.ts";
import { Banners } from "./Banners.tsx";
import { ChatHeader } from "./ChatHeader.tsx";
import { Transcript } from "./Transcript.tsx";

export function Conversation({
  contextKey,
  title,
  status,
  transcript,
  transcriptVersion,
  loading,
  loadingOlder,
  historyError,
  hasMoreHistory,
  blockedInfo,
  onCancel,
  onResume,
  onLoadOlder,
  onOpenAttachment,
  loadAttachment,
}: {
  contextKey: string;
  title: string;
  status: SessionStatus;
  transcript: TranscriptModel;
  transcriptVersion: number;
  loading: boolean;
  loadingOlder: boolean;
  historyError: boolean;
  hasMoreHistory: boolean;
  blockedInfo: BlockedInfo | null;
  onCancel: () => void;
  onResume: () => void;
  onLoadOlder: () => void;
  onOpenAttachment: (artifact: string) => void;
  loadAttachment: (artifact: string) => Promise<Blob>;
}) {
  const scrollRef = useRef<HTMLElement | null>(null);
  const nearBottomRef = useRef(true);
  const lastContextRef = useRef<string | null>(null);
  const lastVersionRef = useRef(transcriptVersion);
  const previousLoadingOlderRef = useRef(loadingOlder);
  const previousScrollHeightRef = useRef(0);

  useEffect(() => {
    if (!hasMoreHistory || loading || loadingOlder || historyError) return;
    const element = scrollRef.current;
    if (!element) return;
    if (element.scrollHeight <= element.clientHeight + 4) {
      onLoadOlder();
    }
  }, [
    hasMoreHistory,
    loading,
    loadingOlder,
    historyError,
    transcriptVersion,
    contextKey,
    onLoadOlder,
  ]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const contextChanged = lastContextRef.current !== contextKey;
    lastContextRef.current = contextKey;
    const previousLoadingOlder = previousLoadingOlderRef.current;
    previousLoadingOlderRef.current = loadingOlder;
    if (loadingOlder) return;
    if (contextChanged) {
      nearBottomRef.current = true;
      element.scrollTop = element.scrollHeight;
      lastVersionRef.current = transcriptVersion;
      previousScrollHeightRef.current = element.scrollHeight;
      return;
    }
    if (previousLoadingOlder && !loadingOlder) {
      const delta = element.scrollHeight - previousScrollHeightRef.current;
      if (delta > 0) element.scrollTop += delta;
    }
    if (nearBottomRef.current || transcriptVersion !== lastVersionRef.current) {
      if (nearBottomRef.current) element.scrollTop = element.scrollHeight;
    }
    lastVersionRef.current = transcriptVersion;
    previousScrollHeightRef.current = element.scrollHeight;
  }, [contextKey, transcriptVersion, loading, loadingOlder]);

  return (
    <>
      <ChatHeader title={title} />
      <section
        className="min-h-0 flex-1 overflow-y-auto px-6"
        id="chat-scroll"
        aria-label="对话"
        ref={scrollRef}
        onScroll={(event) => {
          const element = event.currentTarget;
          nearBottomRef.current =
            element.scrollHeight - element.clientHeight - element.scrollTop < 120;
          if (
            element.scrollTop < 80 &&
            !loading &&
            !loadingOlder &&
            !historyError &&
            hasMoreHistory
          ) {
            onLoadOlder();
          }
        }}
      >
        <div className="mx-auto flex w-full max-w-[760px] flex-col gap-6 py-4">
          <Transcript
            transcript={transcript}
            loading={loading}
            loadingOlder={loadingOlder}
            onOpenAttachment={onOpenAttachment}
            loadAttachment={loadAttachment}
          />
        </div>
      </section>
      <Banners
        status={status}
        blockedInfo={blockedInfo}
        onCancel={onCancel}
        onResume={onResume}
      />
    </>
  );
}
