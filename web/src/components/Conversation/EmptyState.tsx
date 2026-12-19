import { ConversationEmptyState } from "@/components/ai-elements/conversation";

export function EmptyState() {
  return (
    <div className="flex min-h-[62vh] items-center justify-center">
      <ConversationEmptyState
        className="gap-5"
        description=""
        icon={
          <img
            className="mx-auto size-[72px] object-contain mix-blend-multiply select-none"
            src="/hibo-icon.png"
            alt=""
          />
        }
        title="今天想做什么？"
      />
    </div>
  );
}
