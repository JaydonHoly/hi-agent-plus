# CLI 合同

命令名：`hips`。入口：`dist/cli/main.js`。

## 1. 全局参数

```text
hips [--home <dir>] <command> [options]
```

- `--home <dir>` 指定数据目录，同时是 hibo home。也可用 `HIPS_HOME` 环境变量。
- 优先级：`--home` > `HIPS_HOME` > `~/.hips`。
- `-h` / `--help` 输出命令帮助，退出码 0。
- `--version` 输出版本，退出码 0。

## 2. 命令

### `hips init`

```text
hips init [--provider <openai-compatible|anthropic>] [--base-url <url>] [--model <name>] [--api-key <key>]
```

- 创建 `.hips` 目录布局：`skills/`、`workspace/`、`run/`、`logs/`、`app/session-meta/`。
- 写入内置 Skill `skills/hips-workspace-tools/SKILL.md`（已存在时不覆盖），让 hibo Agent 通过本 CLI 管理工作区与会话。
- 写入唯一 `config.toml`，模型名为 `default`。
- `provider` 缺省 `openai-compatible`。`openai-compatible` 缺省 `base-url` 为 `https://api.deepseek.com/v1`，缺省 `model` 为 `deepseek-chat`；`api-key` 可留空。选择 `anthropic` 时 `base-url` 与 `model` 必填。
- 缺参数时在交互式终端提示输入；`openai-compatible` 的 `base-url`、`model` 提示显示 DeepSeek 默认值。非交互终端使用 DeepSeek 默认值（`openai-compatible`）或对必填缺失报错（`anthropic`），退出码 1。
- 输入 API key 时不回显，也不写入标准输出。
- `config.toml` 已存在时立即报错，不进入参数提示，不覆盖，退出码 1。
- 配置格式和语义由 hibo 校验。本命令不解析 TOML，不复制 hibo 校验规则。
- 成功退出码 0。

### `hips serve`

- 在本地服务前台启动唯一 hibo Host 与 HTTP API。
- 成功后输出服务地址和 home。服务 token 不输出。
- 首次启动由系统分配端口并记录到 `app/service-port`；之后启动优先使用 `--port`，其次复用记录的端口。端口被占用时报错并提示关闭占用进程或使用 `--port <其他端口>`，不静默改端口。
- `config.toml` 不存在时自动创建 DeepSeek 默认配置（`https://api.deepseek.com/v1`、`deepseek-chat`、空 `api_key`）后启动。
- 已有存活本地服务时报错，退出码 1。
- `Ctrl+C` 时按有序停机流程清理。

### `hips run`

```text
hips run <text...> [--session <id>] [--cwd <dir>] [--delivery <steer|interrupt|next_turn>]
```

- 服务未运行时自动以后台分离进程拉起服务，并等待就绪。
- 未指定 `--session` 时创建新会话。工作目录取 `--cwd` 或当前目录。标题取任务文本前 40 个字符。
- 指定 `--session` 时复用会话。会话存在运行中 Turn 或阻塞时报错，退出码 1。
- 提交前生成 `clientId`。服务端重试时数量由调用方控制。
- 标准输出只写助手文本（模型文本增量或冻结文本）。工具调用、阻塞和错误写标准错误。
- 事件流连接中断或正常结束时，按已有事件序号 `seq` 重连；超过 20 次重连尝试仍无终态时输出错误并以退出码 1 结束。连接中断后，当前步骤的实时增量可能跳过，最终以冻结文本补齐该步骤，避免重复或漏字；后续步骤恢复正常流式输出。`run` 与 `chat` 遵循相同规则。
- 退出码：

| 退出码 | 含义 |
| --- | --- |
| 0 | Turn 完成（`completed`） |
| 1 | 参数错误、服务错误、Turn 失败或阻塞 |
| 130 | Turn 被取消（`canceled`）或用户中断 |

### `hips chat`

```text
hips chat [--session <id>] [--cwd <dir>]
```

- 交互式多轮会话。未指定 `--session` 时创建新会话。
- 输入 `/exit` 或文件结束（Ctrl+D）退出，退出码 0。
- 每轮提交后等待该轮结束，再接受下一轮输入。
- 标准输出只写助手文本。提示符、工具进度和错误写标准错误。
- 某一轮失败或阻塞时打印错误并继续交互。阻塞轮次不能自动继续；用户可退出后用其他接口恢复。

### `hips sessions`

- 列出所有会话：ID、标题、状态、工作目录、更新时间。
- 服务未运行时自动拉起。
- 输出到标准输出。

### `hips workspace`

工作区管理命令，服务未运行时自动拉起：

```text
hips workspace list
hips workspace create --path <绝对路径> [--name <名称>]
hips workspace rename <工作区ID> --name <名称>
hips workspace set-path <工作区ID> --path <绝对路径>
hips workspace delete <工作区ID>
hips workspace sessions <工作区ID>
```

- `create` 的路径必须是已存在的目录；新工作区排在最前。`name` 可省略或为空，展示时回退为目录名。
- `rename` 的 `--name` 可为空字符串（回退为目录名）。
- `set-path` 同步更新该工作区会话的工作目录。
- `delete` 会终止并清理该工作区全部会话；默认工作区不能删除。
- `sessions` 列出该工作区全部会话（含归档会话），包含归档列。

### `hips session`

会话管理命令，服务未运行时自动拉起：

```text
hips session create --workspace <工作区ID> [--title <标题>]
hips session rename <会话ID> <新标题>
hips session archive <会话ID>
hips session unarchive <会话ID>
hips session delete <会话ID>
```

- `create` 在指定工作区创建会话。
- `archive` / `unarchive` 修改归档标记，归档会话从默认列表隐藏。
- `delete` 直接终止运行并清理执行数据。

### `hips restart`

- 请求本地服务重启唯一 hibo Host，使 `config.toml` 和 `skills/` 变更生效。
- 服务未运行时自动拉起后执行重启。
- 存在运行中 Turn 或阻塞时返回 `409 busy`，退出码 1。
- 成功时输出 Host 状态，模型名可从配置读取时一并输出，退出码 0。

### `hips stop`

- 停止正在运行的本地服务及其 hibo Host。
- 服务未运行时不自动拉起，输出“本地服务未运行”，退出码 0。
- 服务处于启动窗口（已持锁、尚未写发现文件）时等待其就绪后停止；等待超时报错，退出码 1。
- 等待服务进程退出，并确认 `run/service.json`、`run/service.lock`、`run/api.json` 已清理后输出“本地服务已停止”，退出码 0。等待超时或文件残留时报错，退出码 1。
- 运行中的 Turn 会被中断，hibo 持久化数据保留。

## 3. 服务自动拉起

- `run`、`chat`、`sessions`、`workspace`、`session`、`restart` 发现服务未运行时启动。`stop` 不自动启动服务。

```text
node <package>/dist/service/main.js --home <home>
```

- 子进程分离运行，标准输入输出被忽略。日志写 `<home>/logs/app.log`。
- CLI 轮询 `run/service.json`，并验证 `GET /health` 与 `GET /v2/info` 通过认证。
- 等待上限 20 秒。超时后报错并提示查看 `logs/app.log`。
- 记录的端口被占用时直接报错，并提示关闭占用进程或运行 `hips serve --port <其他端口>` 更换端口。
- `config.toml` 不存在时，服务自动创建 DeepSeek 默认配置后启动。

## 4. 退出码总表

| 退出码 | 含义 |
| --- | --- |
| 0 | 成功 |
| 1 | 一般错误：参数、初始化、服务、Host、Turn 失败或阻塞 |
| 130 | Turn 取消或用户中断 |
