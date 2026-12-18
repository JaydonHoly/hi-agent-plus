import fs from "node:fs";
import path from "node:path";
import type { HipsPaths } from "../shared/paths.js";

const SKILL_DIR_NAME = "hips-workspace-tools";

const SKILL_CONTENT = `---
name: hips-workspace-tools
description: 管理 hi-agent-plus 工作区与会话：列出、创建、重命名、改路径、删除工作区；查看、创建、重命名、归档、取消归档、删除会话。
---

# hi-agent-plus 工作区与会话工具

使用本地 CLI \`hips\`。它和 Web 页面共用同一个本地服务与数据。不要直接编辑数据目录里的 JSON 文件。

## 工作区

- 查看工作区列表：\`hips workspace list\`
- 创建（路径必须是已存在的绝对目录）：\`hips workspace create --path <目录> [--name <名称>]\`
- 重命名：\`hips workspace rename <工作区ID> --name <名称>\`
- 修改路径：\`hips workspace set-path <工作区ID> --path <目录>\`
- 删除（同时终止并清理该工作区下的会话）：\`hips workspace delete <工作区ID>\`
- 查看工作区里的会话：\`hips workspace sessions <工作区ID>\`

## 会话

- 创建会话：\`hips session create --workspace <工作区ID> [--title <标题>]\`
- 重命名会话：\`hips session rename <会话ID> <新标题>\`
- 归档会话：\`hips session archive <会话ID>\`
- 取消归档：\`hips session unarchive <会话ID>\`
- 删除会话（立即终止运行并清理执行数据）：\`hips session delete <会话ID>\`
`;

export function writeBuiltinSkill(paths: HipsPaths): void {
  const dir = path.join(paths.skillsDir, SKILL_DIR_NAME);
  const file = path.join(dir, "SKILL.md");
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, SKILL_CONTENT, { encoding: "utf8", flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return;
    throw error;
  }
}
