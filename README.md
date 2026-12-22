# hi-agent-plus

基于 `hibo@0.4.2` 的单机通用智能体：本地服务、CLI 与 Web 页面。

Web 前端使用 React + Vite。本地服务托管构建后的页面，浏览器通过同一服务的 HTTP/SSE API 工作。

## 环境要求

- Node.js 22.18 及以上。
- Windows x64 或 Linux x64。
- 用户级 npm 配置中有公司 Nexus 仓库的认证 token：

```ini
//nexus.bjgongruan.com/repository/npm-hosted/:_authToken=<token>
```

`hibo`、`hibo-win32-x64`、`hibo-linux-x64`、`hibo-dialogue-ui@0.1.0` 在 `package.json` 中来自公司 Nexus 的 tarball 地址。`react`、`react-dom`、`vite`、TypeScript 等从默认 npm registry 安装。对话时间轴 UI 使用已发布的 `hibo-dialogue-ui` SDK，样式从 `hibo-dialogue-ui/style.css` 引入。

## 安装与构建

```sh
npm install
npm run build
```

构建产物在 `dist/` 与 `web-dist/`：`dist/` 包含本地服务和 CLI，`web-dist/` 包含 Web 页面与静态资源。可以用 `npm link` 注册全局 `hips` 命令，或直接调用 `node dist/cli/main.js`。

## 快速开始

```sh
# 1. 初始化 ~/.hips（也可用 --home <dir> 或 HIPS_HOME 指定目录）
hips init \
  --provider openai-compatible \
  --base-url https://api.example.com/v1 \
  --model your-model \
  --api-key your-key

# 2. 执行一次任务。服务未运行时自动后台拉起
hips run "你好"

# 3. 交互式多轮会话
hips chat

# 4. 查看会话
hips sessions

# 5. 前台启动本地服务，同时提供 Web 页面
hips serve
# 终端输出 http://127.0.0.1:<port>，在浏览器打开即可

# 6. 停止后台本地服务及其 hibo Host
hips stop
```

`hips run` 自动拉起的后台服务同样提供 Web 页面。首次启动端口会记录到 `<home>/app/service-port`，之后重启复用同一端口（也可用 `hips serve --port <端口>` 更换）。端口读取 `<home>/run/service.json` 的 `port`。页面 URL 只需 `http://127.0.0.1:<port>`，服务会把当前服务 token 注入页面。

`hips init` 写入唯一 `config.toml`。默认模型为 DeepSeek（`https://api.deepseek.com/v1`、`deepseek-chat`）；服务在缺少配置时也会自动写入该默认配置。配置含明文 `api_key`，不要提交到版本库。模型接入可在 Web 设置页修改并自动重启 Host；修改提示词、工具权限或 `skills/` 后，执行 `hips restart` 使唯一 hibo Host 重新加载。

## Web 页面

- 工作区由服务端持久化：左上角添加按钮打开目录选择弹窗选择本机目录，并可输入名称；未命名时显示目录名。工作区按添加顺序展示（新加的置顶），可拖动排序；悬停显示更多按钮，支持重命名和删除；默认工作区不可删除。
- 鼠标悬停工作区时右侧浮出会话列表，顶部固定“新建会话”，会话列表超过高度后滚动，已归档会话在底部折叠区中展示并可取消归档。
- 新建会话不需要先命名。在输入框发送第一条消息时，会话标题由该消息或附件名自动生成。
- 会话列表悬停时显示归档按钮和更多菜单（重命名、删除）。删除会直接终止运行中的 Turn 并清理该会话执行数据；共享记忆与工作目录文件保留。
- 工作区图标外圈显示状态环：存在运行中会话时蓝色呼吸；存在阻塞会话时黄色；后台会话完成且未查看时绿色；只有实际查看某个会话后该会话的已完成提示才清除。`prefers-reduced-motion` 下关闭呼吸动画。
- 对话区使用 `hibo-dialogue-ui` SDK 的 `Conversation` 与 transcript 投影按 hibo 事件渲染用户消息、流式回复、思考过程、工具调用/结果、阻塞、取消与失败。SSE 断线后按事件序号重连并重建投影。
- 输入框支持附件、Enter 发送、Shift+Enter 换行。单按钮在发送与停止之间切换；运行中且有输入时按钮变为发送以插话。
- 输入框底部显示当前默认模型；点击可更新并切换模型，也可选择模型思考深度（关闭/极低/低/中/高/超高/最高），切换后自动保存配置并重启 Host；未配置模型时点击进入模型配置。
- 阻塞时显示重试与取消横幅。重试成功后回到运行态，直到 Turn 结束前不会被轮询中残留的 `blocked` 状态覆盖；页面刷新后仍保持运行态。Host 不可用时显示重启横幅。
- 默认模型服务为 DeepSeek。启动时如果没有可用的模型 API Key，会自动弹出独立的“配置模型”弹窗，直接展示服务商、API Key 与模型选择，并聚焦 API Key 输入框。
- 底部左侧是设置入口。设置弹窗包含“模型接入”和“系统信息”：模型接入提供 DeepSeek、OpenAI、Anthropic、Kimi、SiliconFlow、OpenRouter、Ollama 和自定义服务商；选择服务商后只需填写 API Key，页面自动获取模型列表供选择，并用状态灯显示连通性；保存后写入 `config.toml` 并自动重启 Host，存在运行中或阻塞会话时拒绝保存。连接状态悬浮在设置按钮右侧表面，默认隐藏，只在断开连接或重新连接后显示提示。
- 本地服务同时提供工作区与会话管理 HTTP API，并为 hibo Agent 安装内置 Skill（`skills/hips-workspace-tools`），通过 `hips workspace` / `hips session` CLI 工具管理工作区、路径、会话归档、重命名和删除。

前端源码结构：

```text
web/
├── index.html                   # Vite 入口与启动占位符
├── public/hibo-icon.png         # 产品图标
└── src/
    ├── main.tsx                 # React 挂载与样式入口
    ├── App.tsx                  # 页面布局与控制器绑定
    ├── types.ts                 # API 与界面类型
    ├── api/client.ts            # HTTP/SSE 客户端
    ├── app/AgentController.ts   # 浏览器状态与交互编排（含 SDK transcript 与事件批处理）
    ├── core/                    # 纯逻辑：工作区状态、格式化、图标
    ├── components/
    │   ├── Sidebar/             # 工作区与会话侧栏
    │   ├── Composer/            # 输入框、附件、发送/停止
    │   └── Overlays/            # 对话框与提示
    └── styles/                  # 按区域拆分的样式；对话时间轴样式由 hibo-dialogue-ui 提供
```

## 命令

| 命令 | 说明 |
| --- | --- |
| `hips init` | 创建 `.hips` 目录布局并写入模型配置 |
| `hips serve` | 前台启动本地服务并托管 Web 页面 |
| `hips run <text...>` | 提交一次任务，流式输出助手文本 |
| `hips chat` | 交互式多轮会话 |
| `hips sessions` | 列出会话 |
| `hips workspace ...` | 工作区 list/create/rename/set-path/delete/sessions |
| `hips session ...` | 会话 create/rename/archive/unarchive/delete |
| `hips restart` | 重启唯一 hibo Host，应用配置和技能变更 |
| `hips stop` | 停止本地服务及其 hibo Host |

全局参数：`--home <dir>`（优先级最高）、`HIPS_HOME`、默认 `~/.hips`。

完整的命令、退出码与 HTTP/SSE 合同见：

- [CLI 合同](docs/specs/CLI.md)
- [本地 HTTP API](docs/specs/API.md)
- [架构与状态归属](docs/architecture.md)
- [防御规则](docs/specs/defensive-patterns.md)

## 数据目录

默认 `~/.hips/`，同时是唯一的 hibo home。

```text
~/.hips/
├── config.toml                 # 唯一模型配置，含 api_key
├── skills/                     # 共享 Skills，hibo 启动时读取；含内置 hips-workspace-tools
├── workspace/                  # 默认工作目录（默认工作区初始路径）
├── data/                       # hibo 执行数据与唯一共享记忆（应用不直接读写）
├── logs/agent.log              # hibo 日志
├── logs/app.log                # 本地服务日志
├── run/api.json                # hibo Host 发现文件
├── run/agent.lock              # hibo Host 单实例锁
├── run/service.json            # 本地服务发现文件
├── run/service.lock            # 当前实例记录（pid/token）；单实例由 OS 通道保证
└── app/
    ├── service-port            # 上次成功监听的本地服务端口
    ├── workspaces.json         # 工作区名称、路径与展示顺序
    └── session-meta/
        └── <session-id>.json   # 会话标题、工作目录、所属工作区、归档标记与时间戳
```

- 一个 home 只有一个本地服务和一个 hibo Host。
- 会话工作目录由应用传给模型作为上下文提示，不是沙箱。hibo 工具以当前系统用户权限运行。
- 共享记忆只有一份 `data/memory/memory.jsonl`。删除会话不删除共享记忆。

## 测试

```sh
npm test
```

测试使用真实 hibo 二进制，外部模型服务由 `test/fixtures/mock-model-server.mjs` 充当最外边缘替身。每个测试在系统临时目录下新建独立 `.hips`。

## 当前边界

- 只监听 `127.0.0.1`。本机单用户使用。
- 不做模型协议适配和 hibo 源码改动；不注册自定义函数工具。Agent 工具通过内置 Skill 调用 `hips` CLI（CLI 再调用本地 HTTP API）。
- Web 页面只面向当前本地服务，不支持远程访问或多用户协作。工作区与归档状态由服务端持久化；浏览器本地偏好（活动会话、已读 Turn ID、阻塞重试标记）按服务 origin 存在 `localStorage`。服务重启复用已记录端口；更换端口后这些浏览器偏好不保留，工作区、会话与共享记忆仍保留。
- 权限固定为完全权限。模型通过设置页“模型接入”配置并写入 `config.toml`。
- `hibo@0.4.2` 平台包只支持 win32-x64 与 linux-x64。
- 历史会话中已持久化的工具输出乱码预览不做追溯修复；新会话的输出解码由 hibo Host 完成。
