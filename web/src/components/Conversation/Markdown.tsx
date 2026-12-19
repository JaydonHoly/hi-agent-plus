import { MessageResponse } from "@/components/ai-elements/message";

export function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  if (!text) return null;
  return <MessageResponse isAnimating={streaming}>{text}</MessageResponse>;
}
