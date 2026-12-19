import {
  Tool,
  ToolContent,
  ToolHeader,
  ToolInput,
  ToolOutput,
  type ToolPart,
} from "@/components/ai-elements/tool";
import type { ToolEntry } from "../../core/transcript.ts";

function toToolPart(tool: ToolEntry): ToolPart {
  const state =
    tool.state === "running"
      ? "input-available"
      : tool.state === "ok"
        ? "output-available"
        : "output-error";
  return {
    type: "dynamic-tool",
    toolName: tool.name,
    toolCallId: tool.callId,
    state,
    input: tool.args ?? {},
    ...(tool.state === "ok" ? { output: tool.preview ?? "" } : {}),
    ...(tool.state === "fail" ? { errorText: tool.code ?? tool.preview ?? "失败" } : {}),
  } as ToolPart;
}

export function ToolPanel({ tools }: { tools: ToolEntry[] }) {
  return (
    <div className="space-y-2">
      {tools.map((tool, index) => {
        const part = toToolPart(tool);
        return (
          <Tool defaultOpen={index === 0 || tool.state === "fail"} key={tool.callId}>
            <ToolHeader state={part.state} title={tool.name} toolName={tool.name} type="dynamic-tool" />
            <ToolContent>
              <ToolInput input={part.input} />
              <ToolOutput
                errorText={"errorText" in part ? part.errorText : undefined}
                output={"output" in part ? part.output : undefined}
              />
            </ToolContent>
          </Tool>
        );
      })}
    </div>
  );
}
