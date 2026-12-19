import { AlertTriangleIcon, RotateCcwIcon, XIcon } from "lucide-react";
import type { BlockedInfo, SessionStatus } from "../../types.ts";

export function Banners({
  status,
  blockedInfo,
  onCancel,
  onResume,
}: {
  status: SessionStatus;
  blockedInfo: BlockedInfo | null;
  onCancel: () => void;
  onResume: () => void;
}) {
  if (status !== "blocked") return null;

  return (
    <div className="shrink-0 px-4 pb-2">
      <div
        className="mx-auto flex w-full max-w-[760px] items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
        role="status"
      >
        <AlertTriangleIcon className="size-4 shrink-0 text-amber-600" />
        <span className="shrink-0 font-medium">Turn 已阻塞</span>
        <code className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[11px]">
          {blockedInfo?.code || "blocked"}
        </code>
        {blockedInfo?.message ? (
          <span className="min-w-0 flex-1 truncate" title={blockedInfo.message}>
            {blockedInfo.message}
          </span>
        ) : (
          <span className="flex-1" />
        )}
        <button
          className="grid size-6 shrink-0 place-items-center rounded-md text-amber-800 transition-colors hover:bg-amber-100"
          type="button"
          title="取消"
          aria-label="取消阻塞的 Turn"
          onClick={onCancel}
        >
          <XIcon className="size-3.5" />
        </button>
        <button
          className="flex h-6 shrink-0 items-center gap-1 rounded-md bg-amber-900 px-2 text-[11px] font-medium text-amber-50 transition-colors hover:bg-amber-800"
          type="button"
          title="重试"
          aria-label="重试阻塞的 Turn"
          onClick={onResume}
        >
          <RotateCcwIcon className="size-3" />
          重试
        </button>
      </div>
    </div>
  );
}
