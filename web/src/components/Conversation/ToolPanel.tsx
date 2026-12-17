import { useState } from "react";
import type { IconName } from "../../core/icons.ts";
import type { ToolEntry, TurnEntry } from "../../core/transcript.ts";
import { Icon } from "../Icons.tsx";

const TOOL_ICONS: Record<string, IconName> = {
  read_file: "file",
  file_read: "file",
  grep: "search",
  search: "search",
  edit_file: "edit",
  write_file: "edit",
  shell: "terminal",
  bash: "terminal",
  terminal: "terminal",
};

function toolIconName(name: string): IconName {
  return TOOL_ICONS[name] ?? "code";
}

function summarizeArgs(args: unknown): string {
  if (args === null || args === undefined) return "";
  if (typeof args === "string") return args;
  if (typeof args !== "object") return String(args);
  const record = args as Record<string, unknown>;
  if (typeof record.path === "string") return record.path;
  if (typeof record.command === "string") return record.command;
  if (typeof record.cmd === "string") return record.cmd;
  if (typeof record.pattern === "string") {
    return record.path ? `${record.pattern} · ${String(record.path)}` : record.pattern;
  }
  try {
    const text = JSON.stringify(args);
    return text.length > 90 ? `${text.slice(0, 90)}…` : text;
  } catch {
    return "";
  }
}

function ToolStatus({ tool }: { tool: ToolEntry }) {
  if (tool.state === "running") {
    return (
      <span className="tool-status running" title="执行中">
        <span className="spinner-dot" />
      </span>
    );
  }
  if (tool.state === "ok") {
    return (
      <span className="tool-status" title="完成">
        <Icon name="check" />
      </span>
    );
  }
  return (
    <span className="tool-status fail" title={tool.code || "失败"}>
      <Icon name="close" />
    </span>
  );
}

export function ToolPanel({ turn }: { turn: TurnEntry }) {
  const [collapsed, setCollapsed] = useState(false);
  const previewTool = [...turn.tools].reverse().find((tool) => tool.preview);
  return (
    <div className={`tool-panel${collapsed ? " collapsed" : ""}`}>
      <div className="tool-head">
        <button
          className="tool-toggle"
          type="button"
          aria-expanded={!collapsed}
          title={collapsed ? "展开执行过程" : "收起执行过程"}
          onClick={() => setCollapsed((value) => !value)}
        >
          <span className="tool-head-left">
            <Icon name="terminal" />
            <span className="tool-count">{turn.tools.length}</span>
          </span>
          <Icon name="chevronDown" />
        </button>
      </div>
      <div className="tool-steps">
        {turn.tools.map((tool) => (
          <div className="tool-step" key={tool.callId}>
            <span className="tool-ico">
              <Icon name={toolIconName(tool.name)} />
            </span>
            <code className="tool-name">{tool.name}</code>
            <span className="tool-arg" title={summarizeArgs(tool.args)}>
              {summarizeArgs(tool.args)}
            </span>
            <ToolStatus tool={tool} />
          </div>
        ))}
      </div>
      {previewTool?.preview ? <pre className="tool-code">{previewTool.preview}</pre> : null}
    </div>
  );
}
