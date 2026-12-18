# 架构

## 1. 适用范围

本文件规定 hi-agent-plus 的模块归属、依赖方向、状态所有权和运行边界。

运行依赖：

- `hibo@0.1.0`：本地 Agent Host 与 Node.js SDK。
- Node.js 22.18 及以上。
- Windows x64 或 Linux x64。

## 2. 运行形态

一个用户只有一个 `.hips` 数据目录。该目录同时是 hibo 的 home。

```text
~/.hips/
├── config.toml                 # 唯一模型配置。应用写入，hibo 启动时读取。
├── skills/                     # 共享 Skills。hibo 启动时读取；含内置 hips-workspace-tools Skill。
├── workspace/                  # hibo Host 的默认工作目录（默认工作区初始路径）。
├── data/                       # hibo Host 独占的执行数据、记忆、附件、产物、任务。
├── logs/
│   ├── agent.log               # hibo 日志。
│   └── app.log                 # 本地服务日志。
├── run/
│   ├── api.json                # hibo Host 发现文件。hibo 写入，HostManager 清理失效文件。
│   ├── agent.lock              # hibo Host 单实例锁。
│   ├── service.json            # 本地服务发现文件。
│   └── service.lock            # 本地服务当前实例记录（pid/token/startedAt）。
└── app/
    ├── workspaces.json         # 工作区元数据与展示顺序。
    └── session-meta/
        └── <session-id>.json   # 应用会话元数据（标题、工作目录、工作区、归档标记）。
```

目录覆盖顺序：`--home <dir>` > `HIPS_HOME` > `~/.hips`。

进程边界：

- 一个本地服务进程 `hips` 本地服务。它监听 `127.0.0.1` 的随机端口。
- 一个 hibo Host 进程 `hibo.exe` / `hibo`。它绑定同一个 home 和默认 workspace。
- CLI 通过本地服务的 HTTP API 工作。
- Web 页面是本地服务托管的静态单页应用。浏览器从同一服务加载页面和构建资源，用页面注入的服务 token 调用 `/v1` HTTP/SSE API。
- 模型供应商和用户工作目录在进程外。

仓库目录：

- `src/`：本地服务与 CLI 的 TypeScript 源码，构建到 `dist/`。
- `web/`：React + Vite 前端源码。
- `web-dist/`：Vite 构建产物。本地服务从这里提供静态页面与资源。该目录由 `npm run build` 生成，不手工修改。

## 3. 模块关系

```mermaid
graph TD
  CLI["cli/main.ts<br/>命令分发"] --> LC["cli/local-client.ts<br/>服务发现、自动拉起、HTTP/SSE"]
  CLI --> CMD["cli/commands.ts<br/>命令与终端渲染"]
  CLI --> PROF["service/profile.ts<br/>初始化配置与检查"]
  LC --> PROF
  LC -->|"HTTP + Bearer token<br/>127.0.0.1"| API["service/http-api.ts<br/>鉴权、路由、JSON/SSE"]
  CMD -. "仅 hips serve 动态加载" .-> MAIN["service/main.ts<br/>组合根"]
  MAIN --> HM["service/host-manager.ts<br/>唯一 Host 生命周期"]
  MAIN --> AS["service/agent-service.ts<br/>会话编排"]
  MAIN --> API
  MAIN --> SI["service/service-instance.ts<br/>发现文件与单实例锁"]
  API --> AS
  API --> HM
  API --> STATIC["service/web-static.ts<br/>静态资源与启动注入"]
  API --> FS["service/fs-browse.ts<br/>目录列表（目录选择器）"]
  STATIC --> WEBDIST["web-dist/<br/>Vite 构建产物"]
  WEB["web/<br/>React 页面与控制器"] -->|"HTTP + Bearer token<br/>127.0.0.1"| API
  WEB -->|"npm run build"| WEBDIST
  AS --> SM["service/session-meta.ts<br/>会话元数据"]
  AS --> WS["service/workspace-store.ts<br/>工作区元数据与顺序"]
  AS --> HM
  HM -->|"SDK HTTP/JSON"| HOST["hibo Host<br/>hibo.exe"]
  HM -->|"子进程"| HOST
  AS -->|"直接 SSE（连接信息来自 HostManager）"| HOST
  HOST -->|"启动时读取"| CFG["config.toml · skills/"]
  HOST -->|"独占写入"| DATA["data/ · logs/agent.log · run/agent.lock"]
  HOST -->|"写入发现文件"| RUNAPI["run/api.json"]
  HM -->|"读取探测、停止或残留时删除"| RUNAPI
  AS --> META["app/session-meta/"]
  WS --> WSFILE["app/workspaces.json"]
  PROF --> CFG
  PROF --> BSKILL["skills/hips-workspace-tools/SKILL.md"]
  CMD -->|"CLI tool commands"| LC
  BSKILL -.->|"Agent 通过 shell 调用 hips workspace/session"| CMD
  SI --> RUN["run/service.json · service.lock"]
  HOST --> MODEL["模型供应商"]
  HOST --> WORK["会话工作目录（绝对路径）"]

  HM -. "启动失败、残留 api.json、子进程退出" .-> API
  AS -. "hibo 不可用或调用失败" .-> API
  WS -. "非法/重复路径、损坏文件" .-> API
  FS -. "目录不存在、不可读" .-> API
  STATIC -. "缺失资源、路径非法" .-> API
  WEB -. "host_unavailable · 事件流断开" .-> API
```

前端源码分层：

- `web/src/components/`：按界面区域拆分。`Sidebar/` 管理工作区与会话列表，`Conversation/` 管理标题、消息、工具过程、阻塞与 Host 横幅，`Composer/` 管理输入、附件与发送/停止按钮，`Overlays/` 管理对话框与提示。
- `web/src/app/AgentController.ts`：浏览器状态的唯一所有者。它调用 API，维护会话列表、活动会话、事件投影、SSE 重连、轮询、上传、对话框和临时提示。React 组件只读状态并调用控制器方法。
- `web/src/core/`：纯逻辑模块。`workspaces.ts` 负责工作区分组、状态环派生和已读 Turn 记录；`transcript.ts` 把事件投影为消息和 Turn；`format.ts` 负责路径、标题与错误文本；`icons.ts` 保存图标几何。
- `web/src/api/client.ts`：服务 HTTP/SSE 客户端。它只访问同源 `/v1`，携带注入的服务 token。

依赖方向：

- `cli` 通过本地 HTTP API 访问会话和 Host。`hips init` 直接调用 `profile.ts`；`cli/local-client.ts` 用 `profile.ts` 的 `isProfileInitialized` 判断能否自动拉起服务。`hips serve` 只在执行该命令时动态加载 `service/main.ts`；其他 CLI 命令不加载 hibo 依赖。
- `http-api.ts` 调用 `agent-service.ts` 与 `fs-browse.ts`。Host 状态、重启和停止调用 `host-manager.ts`。目录列表只读，供 Web 目录选择器使用。
- `http-api.ts` 调用 `web-static.ts` 提供无鉴权的 GET 静态入口。`web-static.ts` 只读取 `web-dist/`，把服务 token、版本与协议注入 `index.html`。它只依赖 Node 标准库和 `shared/errors.ts`，不读取会话或 Host 状态。
- `agent-service.ts` 调用 `host-manager.ts` 取当前 SDK 客户端与 Host 连接信息，并直接读取 hibo Host 的 SSE 接口。它调用 `session-meta.ts` 与 `workspace-store.ts` 读写元数据，并编排工作区路径变更后的会话更新与删除工作区时的会话清理。
- `host-manager.ts` 是唯一持有 `AgentClient` 和 Host 子进程的模块。它读取 `run/api.json`，并在停止、替换旧 Host 或清理失效发现文件时删除该文件。
- `session-meta.ts` 依赖 `shared/paths.ts`、`shared/errors.ts`、`shared/fs.ts`、`shared/log.ts`、`shared/protocol.ts` 和 `workspace-store.ts`，用于解析/迁移会话所属工作区。`workspace-store.ts` 只负责 `app/workspaces.json`；默认工作区记录 id 为 `default`。`profile.ts` 依赖 `shared/paths.ts`、`builtin-skill.ts` 和 Node 标准库。
- 只有 `service-instance.ts` 写 `run/service.json` 和 `run/service.lock`，并持有本地服务单实例通道。
- 只有 hibo Host 写 `data/`、`logs/agent.log`、`run/agent.lock` 和正常写入 `run/api.json`。应用不读写 `data/` 下的 hibo 执行数据。`HostManager` 读取并清理 `run/api.json` 属于 Host 生命周期管理。

## 4. 数据流向

```mermaid
flowchart TD
  U["CLI 调用方 / hibo Agent Skill"] -->|"workspace/session 工具命令"| CLI["cli/commands.ts"]
  CLI -->|"HTTP /v1"| API["http-api.ts"]
  U2["外部 HTTP 调用方"] -->|"POST /v1/sessions · CRUD /v1/workspaces"| API
  API -->|"工作区 CRUD / 排序"| WS["workspace-store.ts"]
  API -->|"目录列表"| FS["fs-browse.ts"]
  WS -->|"原子写"| WSFILE["app/workspaces.json"]
  API -->|"创建元数据"| SM["session-meta.ts"]
  SM -->|"读取工作区归属"| WS
  SM -->|"原子写"| META["app/session-meta/<id>.json"]
  U2 -->|"POST /v1/sessions/{id}/messages<br/>clientId · delivery"| API
  API -->|"校验并附工作目录上下文"| AS["agent-service.ts"]
  AS -->|"读会话工作目录"| SM
  AS -->|"SDK submitMessage"| HM["host-manager.ts"]
  HM -->|"当前 AgentClient"| HOST["hibo Host"]
  HOST -->|"落盘收件箱"| DATA["data/inbox/ · data/turns/ · data/events/ · data/sessions/"]
  HOST -->|"调用模型"| MODEL["模型供应商"]
  MODEL -->|"流式增量 / 冻结响应"| HOST
  HOST -->|"工具批"| TOOLS["内置工具 · Skills · 记忆"]
  TOOLS -->|"读写"| WORK["会话工作目录 / data/"]
  HOST -->|"SSE 增量与持久事件（直连）"| AS
  HM -->|"当前连接信息与代次 signal"| AS
  AS -->|"按 cursor 转发，不复制"| API
  API -->|"SSE 帧 / JSON 回放"| U
  U2 -->|"DELETE /v1/sessions/{id}"| API
  API -->|"直接 deleteData() → 删元数据"| AS
  AS -->|"终止运行并清理执行数据"| HOST
  AS -->|"删除元数据文件"| SM

  WEB["Web 页面<br/>web/"] -->|"GET / · /assets/*<br/>构建产物"| STATIC["service/web-static.ts"]
  STATIC -->|"注入 boot JSON 的 index.html"| WEB
  WEB -->|"GET /v1/sessions · /v1/workspaces · /v1/info<br/>PATCH/DELETE · SSE"| API
  WEB -->|"GET /v1/fs/directories（目录选择器）"| API
  API -->|"会话状态、lastTurn、工作区 · 事件帧"| WEB
  WEB -->|"localStorage：活动会话、已读 Turn ID、重试标记"| BROWSER["浏览器本地存储"]

  HOST -. "启动/重启失败、退出" .-> HM
  HM -. "host_unavailable" .-> API
  SM -. "非法路径、损坏文件" .-> API
  WS -. "非法/重复路径、损坏文件" .-> API
  FS -. "目录不存在、不可读" .-> API
```

Web 数据流不变量：

- 会话、Turn、消息、工具过程、阻塞与 Host 状态的唯一来源是本地服务和 hibo。前端不持久化这些数据副本。断线或刷新后，前端用会话详情和 `events(after cursor)` 重建投影。
- SSE 重连复用最后处理的持久事件 cursor。`model.delta` 的 cursor 为 `null`，前端只把它作为暂态流式文本，`model.committed` 到达后以冻结文本为准。
- 阻塞 Turn 重试成功后，hibo 快照在 Turn 结束前仍保留 `blocked` 记录。前端在 `hips.resumedTurns.v1` 记录本地重试标记。标记有效时，活动会话保持 `running`，不因轮询中的残留 `blocked` 禁用输入或重现横幅。收到新的 `turn.blocked`、`turn.ended`、`turn.started` 事件，或会话状态变为 `idle`、`running` 时清除标记；`unknown` 表示 Host 暂不可用，保留标记等待恢复。Host 重启后的 resync 丢弃未冻结的流式文本，避免以新 attempt 重放的增量与旧文本拼接。
- 会话标题在首次发送时由第一条用户文本或附件名生成。生成规则在前端 `autoTitle`，只影响创建请求的 `title` 字段。
- 工作区状态环的优先级固定为：需要处理（存在 `blocked` 会话）> 运行中（存在 `running` 会话）> 已完成（存在未读 completed Turn）> 空闲。只有存在运行中会话时执行呼吸动画。已归档会话不参与工作区状态环和会话数量。
- 工作区名称取 `name`，为空时回退为目录最后一段。工作区按服务端返回的顺序展示；新工作区置顶，可拖动排序。默认工作区不可删除。
- 工作区会话已读只在会话被实际查看（加载详情）或活动会话完成 Turn 时更新，打开工作区 flyout 不再清除整个工作区的已完成状态。首次加载且本地没有已读记录时，不把历史已完成会话预标记为已读。
- 已读 Turn ID 和活动会话保存在浏览器 `localStorage`，按服务 origin 隔离；工作区与归档标记由服务端持久化。服务重启更换端口后浏览器 UI 偏好丢失，工作区和会话数据仍保留。
- 活动草稿按 `workspaceId` 跟踪所属工作区；轮询发现工作区路径变化时同步草稿目录，工作区被删除时退回默认工作区草稿。
- 删除会话调用 hibo `deleteData()` 直接终止运行并清理执行数据，不再取消并等待空闲；删除工作区会级联终止并清理其全部会话。

消息路径不变量：

- 提交消息前，调用方冻结 `clientId`。服务端原样传给 hibo。重试必须复用同一个 `clientId`。
- 工作目录上下文由 `agent-service.ts` 在每轮输入前追加。格式为 `[当前工作目录：<绝对路径>]\n<用户文本>`。
- 工作目录是上下文提示，不是权限边界。hibo 工具以当前用户权限运行。
- 同一会话同一时刻只有一个运行中的 Turn。不同会话在同一 Host 内并发执行。
- 应用不保存 Turn、消息和公共事件副本。断线后按快照加 `events(after cursor)` 重建。

## 5. 状态所有权

| 状态 | 所有者 | 位置 | 写入方 |
| --- | --- | --- | --- |
| 模型配置、Skills（含内置 hips-workspace-tools） | 应用初始化 | `.hips/config.toml`、`.hips/skills/` | `profile.ts` 或用户 |
| 工作区元数据、顺序 | `workspace-store.ts` | `.hips/app/workspaces.json` | `workspace-store.ts` |
| 会话元数据（含 workspaceId、archived） | `session-meta.ts` | `.hips/app/session-meta/*.json` | `session-meta.ts` |
| 本地服务发现、记录与单实例通道 | `service-instance.ts` | `.hips/run/service.json`、`service.lock`；OS 命名管道 / 抽象 Unix socket | `service-instance.ts` |
| 应用日志 | `shared/log.ts` | `.hips/logs/app.log` | 服务与 HostManager |
| hibo 子进程与当前客户端 | `host-manager.ts` | 进程内 | `host-manager.ts` |
| hibo 执行数据、共享记忆、附件、产物、任务 | hibo Host | `.hips/data/` | hibo Host |
| hibo 执行锁 | hibo Host | `.hips/run/agent.lock` | hibo Host |
| hibo 发现文件 | hibo Host 写入，HostManager 生命周期清理 | `.hips/run/api.json` | hibo Host；HostManager 删除残留/停止后的文件 |
| hibo 日志 | hibo Host | `.hips/logs/agent.log` | hibo Host |
| Web 构建产物 | Vite 构建 | `web-dist/` | `npm run build` |
| 浏览器界面状态（活动会话、已读 Turn ID、阻塞重试标记、草稿、工作区/会话列表投影、设置弹窗、连接状态、SSE cursor） | `AgentController` | 浏览器内存；`hips.activeSession.v1`、`hips.seenTurns.v1`、`hips.resumedTurns.v1` 存入 `localStorage` | `AgentController` |

## 6. Host 生命周期

- `HostManager.start()` 先探测 `.hips/run/api.json`。
  - 若发现文件失效（`/health` 或鉴权探测失败），直接删除残留 `api.json`，即使文件里的 `home` 与当前路径不一致。
  - 若 Host 仍存活且属于同 home，终止旧 Host 并等待其退出，再删除 `api.json`。
  - 若 Host 仍存活但属于其他 home，拒绝启动并保留发现文件。
- `HostManager` 用 `hibo` 导出的 `resolveHostBinary()` 定位二进制。启动参数为 `--home <home> --workspace <workspace>`。
- 等待 `api.json` 出现，并验证 `/health` 与 `/v1/info` 可用。超时则终止子进程并报错。
- 子进程 stderr 逐行写入 `logs/app.log`。Host 子进程环境设置 `HIPS_HOME=<home>`，使 hibo Agent 通过 shell 调用 `hips` CLI 时操作同一个数据目录。
- 每次成功启动生成一代 Host。`HostManager` 持有当前 `AgentClient` 和该代的 `AbortController`。
- Host 退出或重启时，中止该代 signal。`AgentService` 的长连接事件流随之中止。客户端用现有 cursor 重连，不会持旧 token 重试。
- 事件流由 `agent-service.ts` 直接读取 hibo Host 的 SSE 接口（`/v1/sessions/{id}/events` 或 `/v1/turns/{turnId}/events`）。它不使用 `hibo` SDK 的 `Session.events()`。原因见 [防御规则](specs/defensive-patterns.md)。
- `HostManager.restart()` 串行执行停止与启动。HTTP 层在重启前通过 `AgentService` 查询是否有在途 Turn。存在时返回 `409 busy`。
- 正常停止：中止当前代 signal，终止子进程并等待退出，删除本 home 的 `api.json`，清空当前客户端。

## 7. 会话生命周期

- 工作区：默认工作区在首次读取时写入 `app/workspaces.json`，id 为 `default`，初始名 `默认目录`，路径 `.hips/workspace/`。创建/修改路径要求目录存在且路径唯一；默认工作区不能删除；工作区顺序即文件数组顺序。
- 创建：`POST /v1/sessions` 写 `app/session-meta/<id>.json`，记录 `workspaceId` 与 `archived:false`。可指定 `workspaceId` 或兼容的 `cwd`；未指定时使用默认工作区。工作区修改路径时同步更新其会话的 `workingDirectory`。
- 归档：`PATCH /v1/sessions/{id}` 修改 `archived`，只改元数据，不中断运行。
- 会话 ID 由服务生成，格式 `s_<32 位十六进制>`。该 ID 同时是 hibo 的 sessionId。
- 提交：`POST /v1/sessions/{id}/messages` 校验请求，把工作目录上下文写入输入文本，再调用 hibo SDK。
- 取消与恢复：直接转发 hibo 的 `cancel`、`resume`。
- 删除：
  1. 直接调用 hibo `deleteData()` 终止运行并清理该会话的执行数据，不等待空闲。
  2. `deleteData()` 返回 `not_found` 时忽略；成功或忽略后删除 `app/session-meta/<id>.json`。
  3. Host 不可用等其他错误保留元数据并返回错误。
  4. 元数据不存在时删除仍返回 `204`，保证可重试。
  5. 共享记忆、其他会话、工作目录文件、配置和 Skills 不删除。附件按 hibo 的 TTL 清理。
- 删除工作区：先终止并清理该工作区下全部会话（含归档），再删除工作区记录；默认工作区拒绝删除。

## 8. 本地服务生命周期

- `service/main.ts` 检查 `config.toml` 存在。未初始化时报错退出。
- `service-instance.ts` 先以 home 的真实路径哈希创建操作系统级独占通道：Windows 为命名管道 `\\.\pipe\hips-service-<hash>`，Linux 为抽象 Unix socket `\0hips-service-<hash>`。第二个进程绑定同名通道得到 `EADDRINUSE`，拒绝启动。通道由内核在进程退出或崩溃时自动释放，不依赖删除文件，因此没有失效锁接管竞态。
- 取得通道后写入 `run/service.lock`：`pid`、`token`、`startedAt`。该文件是当前实例记录，供 CLI 判断启动窗口和清理所有权；单实例准入只由 OS 通道决定。
- 生成服务 token。token 写入 `run/service.json`、`run/service.lock` 和 Web 页面启动配置。token 不写日志。
- 启动 HostManager，再启动 HTTP 服务（端口 0，绑定 `127.0.0.1`）。
- 写入 `run/service.json`：版本、协议、pid、端口、token、home、启动时间。
- 收到 `SIGINT` 或 `SIGTERM`，或 `POST /v1/service/stop` 的响应发出后，关闭 HTTP 服务、停止 Host、删除本实例的发现文件与锁文件。
- `hips stop` 通过发现文件中的 PID 等待服务进程退出，并确认 `run/service.json`、`run/service.lock`、`run/api.json` 已清理。仅 `/health` 连接失败不作为停机完成证据。服务在启动窗口（已持锁、尚未写发现文件）内时，`hips stop` 等待其就绪后停止。
- 进程被强杀时，旧 `service.json`、`service.lock` 和 hibo `api.json` 可能残留。OS 通道自动释放；下次启动取得通道后覆盖 `service.lock` 并清理旧 `service.json`。

## 9. 异常与边界

- HTTP 鉴权：除 `GET /health` 和静态 Web GET 入口外，所有请求都要求 `Authorization: Bearer <服务 token>`。未认证的非 GET `/health` 返回 `401`，认证后返回 `405`。不返回 CORS 头。
- 静态 Web GET 入口包括 `/`、`/index.html`、`/assets/*` 和 `/hibo-icon.png`。它们的响应包含内嵌服务 token 的页面或页面资源。服务只监听回环地址，页面中的 token 与 `run/service.json` 中的 token 等价。静态入口只接受 GET。
- 服务 token 只写入 `run/service.json`、`run/service.lock` 和页面注入的启动配置。hibo Host token 只在服务内部使用。CLI 和外部 HTTP 调用方只接触服务 token。
- 模型 `api_key` 只存在于 `config.toml`。应用不读取、不记录、不通过 API 返回它。
- hibo 不可用或网络错误映射为 `503 host_unavailable`；hibo 超时映射为 `504 timeout`。两者 `retryable` 为 `true`。
- 本地服务拒绝启动时退出码为 1，错误写 stderr。
- 未知字段在 HTTP 请求体、路径和查询参数校验一次；进入领域函数的值已确定类型。
- 目录浏览 API 只返回目录项与根路径，不返回文件内容；它与其他 `/v1` 接口一样要求服务 token 且只监听回环地址。
