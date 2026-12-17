import type { IconName } from "../../core/icons.ts";
import { Icon } from "../Icons.tsx";

const QUICK_PROMPTS: Array<{ icon: IconName; title: string; text: string }> = [
  { icon: "folder", title: "查看当前目录", text: "查看当前目录并介绍这个项目" },
  { icon: "code", title: "写脚本并运行", text: "写一个脚本并运行验证" },
  { icon: "doc", title: "总结文件", text: "总结当前目录里的重要文件" },
  { icon: "sparkle", title: "先列计划", text: "先列一个计划再开始" },
];

export function EmptyState({
  onQuickPrompt,
}: {
  onQuickPrompt: (text: string) => void;
}) {
  return (
    <div className="view-empty">
      <img className="empty-icon" src="/hibo-icon.png" alt="" />
      <h2>今天想做什么？</h2>
      <p className="empty-hint">直接输入即可开始，会话标题会自动生成</p>
      <div className="quick-row">
        {QUICK_PROMPTS.map((prompt) => (
          <button
            key={prompt.icon}
            className="quick-btn"
            type="button"
            title={prompt.title}
            aria-label={prompt.title}
            onClick={() => onQuickPrompt(prompt.text)}
          >
            <Icon name={prompt.icon} />
          </button>
        ))}
      </div>
    </div>
  );
}
