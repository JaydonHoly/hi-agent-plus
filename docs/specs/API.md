# 本地 HTTP API

## 1. 适用范围

本文件规定本地服务对 CLI、Web 和其他本机客户端暴露的 HTTP/SSE 合同。

版本：`v2`。路径前缀 `/v2`。

- 服务只监听 `127.0.0.1`。首次启动使用系统分配的端口并记录到 `<home>/app/service-port`，之后重启复用该端口；端口被占用时报错，不静默更换。
- 端口和 token 写入 `<home>/run/service.json`。`<home>/run/service.lock` 记录当前实例的 `pid` 与 `token`，用于实例记录和清理所有权校验。单实例准入由操作系统级命名管道（Windows）或抽象 Unix socket（Linux）保证。
- 除 `GET /health` 和以下静态 Web 入口外，所有请求都要求 `Authorization: Bearer <token>`。
- 不返回 CORS 头。
- JSON 请求体上限为 1 MiB。附件上传上限为 32 MiB。超过上限返回 `413 payload_too_large`。

## 2. 发现文件

`<home>/run/service.json`：

```json
{
  "version": "0.1.0",
  "protocol": 2,
  "pid": 1234,
  "port": 54321,
  "token": "hex",
  "home": "D:\\Users\\user\\.hips",
  "startedAt": "2026-12-17T03:00:00.000Z"
}
```

该文件由 `service-instance.ts` 原子写入。进程退出时删除。客户端读到文件后必须调用 `GET /health` 和 `GET /v2/info` 验证服务身份。

## 3. 错误格式

```json
{
  "error": {
    "code": "not_found",
    "message": "session not found: s_xxx",
    "retryable": false
  }
}
```

| HTTP | code | 含义 |
| --- | --- | --- |
| 400 | `invalid_request` | 路径、查询参数、请求体或领域输入不合法 |
| 401 | `unauthorized` | token 缺失或错误 |
| 404 | `not_found` | 会话或路由不存在 |
| 405 | `method_not_allowed` | 路由存在但方法不支持 |
| 409 | `busy` | 会话或 Host 存在运行中 Turn 或阻塞，当前操作被拒绝 |
| 409 | `idempotency_conflict` | 同一 `clientId` 复用了不同输入 |
| 413 | `payload_too_large` | 请求体超过上限 |
| 500 | `internal` | 服务内部错误 |
| 502 | `provider_unavailable` | 模型服务连接失败、超时或返回错误状态，`retryable` 为 `true` |
| 503 | `host_unavailable` | hibo Host 不可用或网络错误，`retryable` 为 `true` |
| 504 | `timeout` | 等待 hibo Host 操作超时，`retryable` 为 `true` |

hibo 错误映射：

- `not_found` → 404 `not_found`
- `invalid_argument` → 400 `invalid_request`
- `busy` → 409 `busy`
- `idempotency_conflict` → 409 `idempotency_conflict`
- `payload_too_large` → 413 `payload_too_large`
- `host_unavailable` 或网络错误 → 503 `host_unavailable`
- `timeout` → 504 `timeout`
- 其他 → 500 `internal`

## 4. 接口

### Web 静态入口

本地服务从构建产物 `web-dist/` 提供以下只读路径。它们不要求 Bearer token，只接受 `GET`，且不接受查询参数。

- `GET /` 与 `GET /index.html`：返回 Web 页面。服务把启动配置注入页面：

```html
<script>window.__HIPS_BOOT__ = {"token":"<service token>","version":"0.1.0","protocol":2};</script>
```

  JSON 中的 `<`、`>`、`&`、U+2028、U+2029 做转义。响应头包含 `Cache-Control: no-store`。
- `GET /assets/*`：Vite 构建的脚本与样式资源。
- `GET /hibo-icon.png`：页面图标。

静态响应带 `X-Content-Type-Options: nosniff`。缺失资源返回 `404 not_found`。非 `GET` 请求先鉴权：未认证返回 `401 unauthorized`，认证后返回 `405 method_not_allowed`。静态路径解码后不得包含 `.`、`..`、斜杠或 NUL；非法路径返回 `400 invalid_request`。

页面只通过回环地址提供。页面内嵌服务 token，与 `run/service.json` 中的 token 等价。

### `GET /health`

无需认证。

```json
{"status":"ok","version":"0.1.0","protocol":2}
```

### `GET /v2/info`

```json
{
  "version": "0.1.0",
  "protocol": 2,
  "home": "D:\\Users\\user\\.hips",
  "defaultWorkspace": "D:\\Users\\user\\.hips\\workspace",
  "host": {
    "status": "running",
    "model": "deepseek-chat"
  }
}
```

Host 不可用时 `host` 为：

```json
{"status":"unavailable","message":"..."}
```

`GET /v2/info` 在 Host 不可用时仍返回 `200`。`defaultWorkspace` 取默认工作区记录的当前路径。

### 模型配置接口

#### `GET /v2/settings/model`

返回 `{ "modelConfig": ModelConfigView }`：

```json
{
  "modelConfig": {
    "provider": "openai-compatible",
    "baseUrl": "https://api.openai.com/v1",
    "model": "gpt-4o-mini",
    "thinking": "off",
    "apiKeyConfigured": true,
    "configPath": "D:\\Users\\user\\.hips\\config.toml"
  }
}
```

`provider` 为 `openai-compatible` 或 `anthropic`。`thinking` 为 `off`、`minimal`、`low`、`medium`、`high`、`xhigh` 或 `max`，缺省为 `off`。`apiKeyConfigured` 表示是否已保存非空密钥。响应不包含 `api_key` 值。

#### `PUT /v2/settings/model`

请求体：

```json
{
  "provider": "openai-compatible",
  "baseUrl": "https://api.openai.com/v1",
  "model": "gpt-4o-mini",
  "thinking": "high",
  "apiKey": "可选的新密钥",
  "clearApiKey": false
}
```

- `provider`、`baseUrl`、`model` 必填。`baseUrl` 只接受 `http` 或 `https`，不得包含用户名、密码、查询参数或片段；`model` 不得为空。
- `thinking` 可选，允许 `off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`；省略时保留当前值。开启思考深度时写入模型配置的 `reasoning`、`thinking` 与相应 `compat` 字段；`off` 时移除这些字段。
- `apiKey` 可选。省略或空字符串表示保留已保存密钥；非空字符串覆盖已保存密钥。
- `clearApiKey: true` 清空已保存密钥。不能与非空 `apiKey` 同时使用。
- 保存前检查运行中 Turn 或阻塞；存在时返回 `409 busy`，不修改配置。
- 校验通过后原子写入 `<home>/config.toml` 的 `[model.default]`；开启思考深度时同步更新 `[model.default.compat]` 与 `[model.default.compat.thinking_budget_map]`，然后重启 hibo Host。
- 成功返回 `200 { "modelConfig": ModelConfigView, "info": ServiceInfo }`。
- 配置写入后若 hibo Host 重启失败，返回 `503 host_unavailable`，错误消息说明模型配置已保存但 Host 重启失败。此时 `config.toml` 已更新，Host 可能不可用。
- 响应不包含 `api_key` 值。

#### `POST /v2/settings/model/discover`

查询模型服务可用模型并验证连通性。

请求体：

```json
{
  "provider": "openai-compatible",
  "baseUrl": "https://api.openai.com/v1",
  "apiKey": "可选的新密钥"
}
```

- `provider`、`baseUrl` 校验规则与 `PUT /v2/settings/model` 相同。
- `apiKey` 非空时使用该密钥请求模型服务。
- `apiKey` 为空字符串时不携带密钥。
- `apiKey` 省略时，仅当请求的 `provider` 与 `baseUrl` 与 `config.toml` 中保存的配置一致，才使用已保存密钥；`baseUrl` 不同不得发送已保存密钥。
- 使用模型服务的模型列表接口：`openai-compatible` 请求 `GET <baseUrl>/models` 并携带 `Authorization: Bearer`；`anthropic` 请求 `GET <baseUrl>/v1/models` 并携带 `x-api-key` 与 `anthropic-version`。
- 发现请求的 10 秒超时覆盖响应头与响应体读取。请求不跟随 HTTP 重定向，返回 3xx 时按失败处理。
- 成功返回 `200 { "models": [{ "id": "模型 ID" }] }`，按 `id` 排序去重。
- 连接失败、超时或模型服务返回非成功状态时返回 `502 provider_unavailable`。
- 响应不包含 `api_key` 值。

### 工作区接口

工作区保存在 `app/workspaces.json`，由服务端按数组顺序展示（第一项在最前，新工作区创建时置顶）。默认工作区 id 固定为 `default`，名称初始为 `默认目录`，可以重命名、修改路径和调整顺序，但不能删除。

#### `GET /v2/workspaces`

返回 `{ "workspaces": [WorkspaceMeta] }`，按当前顺序排列：

```json
{
  "schemaVersion": 1,
  "id": "w_0123456789abcdef0123456789abcdef",
  "name": "项目",
  "path": "D:\\projects\\foo",
  "createdAt": "2026-12-17T03:00:00.000Z"
}
```

`name` 可以为空字符串；展示名取 `name` 去除首尾空白后的值，空时回退为路径最后一段。

#### `POST /v2/workspaces`

请求体：`{"path":"D:\\projects\\foo","name":"可选名称"}`。

- `path` 必须是非空字符串，指向已存在的目录。服务端保存规范化后的绝对路径。
- 同一路径（按规范路径比较）不能重复登记，冲突返回 `400 invalid_request`。
- `name` 可省略或为空；最长 100 字符。
- 新工作区插入列表首位。返回 `201 { "workspace": WorkspaceMeta }`。

#### `PATCH /v2/workspaces/{id}`

请求体：`{"name":"新名称","path":"D:\\new-path"}`，两项至少给一项。

- `name` 可为空字符串；最长 100 字符。
- `path` 必须是已存在的目录，且不能与其他工作区重复。
- 修改路径会同步更新该工作区所有会话的 `workingDirectory`。
- 返回 `200 { "workspace": WorkspaceMeta }`。

#### `PUT /v2/workspaces/order`

请求体：`{"ids":["id1","id2"]}`。必须恰好包含全部现有工作区 ID 且无重复，否则返回 `400 invalid_request`。返回 `200 { "workspaces": [WorkspaceMeta] }`。

#### `DELETE /v2/workspaces/{id}`

- 默认工作区返回 `400 invalid_request`。
- 先终止并清理该工作区下全部会话（含归档会话），再删除工作区记录。
- 成功返回 `204`；工作区不存在返回 `404 not_found`。
- 共享记忆、工作目录文件与配置不删除。

#### `GET /v2/fs/directories`

查询参数：`path` 可选，必须是已存在的目录绝对路径；省略或空字符串返回根/磁盘列表。

返回：

```json
{
  "path": "D:\\projects",
  "parent": "D:\\",
  "roots": ["C:\\", "D:\\"],
  "entries": [{ "name": "foo", "path": "D:\\projects\\foo" }]
}
```

- 只返回目录项，按名称排序。
- `path` 为空时 `path` 为 `""`、`parent` 为 `null`，`entries` 列出所有可用根路径。
- 非法路径、非目录或无法读取返回 `400 invalid_request`；未知查询参数返回 `400 invalid_request`。

### `GET /v2/sessions`

返回 `{ "sessions": [{ "session": SessionMeta, "status": SessionStatus, "lastTurn": LastTurnSummary | null }] }`。

`lastTurn` 是会话快照中最近一个已结束的 Turn：

```json
{
  "turnId": "t_xxx",
  "status": "completed"
}
```

`status` 取值为 `completed`、`canceled` 或 `failed`。运行中的 Turn 不计入；没有已结束 Turn 或 Host 不可用时，`lastTurn` 为 `null`。该字段始终出现在响应中，从 hibo 快照派生，不单独持久化。

`SessionStatus` 取值：

- `idle`：无运行中 Turn，无阻塞。
- `running`：存在状态为 `running` 的 Turn。
- `blocked`：存在可恢复阻塞。
- `unknown`：hibo Host 不可用，无法查询快照。

hibo@0.4.2 的会话快照不暴露待处理输入；消息已接受但 Turn 尚未启动的极短窗口按快照状态处理。

按 `updatedAt` 降序。损坏的元数据文件记录日志并跳过。

`SessionMeta`：

```json
{
  "schemaVersion": 1,
  "id": "s_0123456789abcdef0123456789abcdef",
  "title": "会话标题",
  "workingDirectory": "D:\\projects\\foo",
  "workspaceId": "w_0123456789abcdef0123456789abcdef",
  "archived": false,
  "createdAt": "2026-12-17T03:00:00.000Z",
  "updatedAt": "2026-12-17T03:00:00.000Z"
}
```

旧版元数据缺失 `workspaceId` 或 `archived` 时，服务读取时按工作目录匹配或自动登记工作区并回写补全。

`GET /v2/sessions` 返回全部会话（包含已归档会话），由调用方按 `archived` 过滤。

### `POST /v2/sessions`

请求体：

```json
{"title":"可选标题","workspaceId":"w_xxx"}
```

或兼容旧调用：

```json
{"title":"可选标题","cwd":"D:\\projects\\foo"}
```

- `workspaceId` 与 `cwd` 最多提供一个。两者都提供返回 `400 invalid_request`。
- `workspaceId` 必须是已存在的工作区，会话工作目录取工作区当前路径。
- 提供 `cwd` 时必须是非空字符串且是已存在的目录；匹配到已有工作区时归入该工作区，否则自动登记一个无名工作区（置顶）并让会话属于它。
- 两者都省略时使用默认工作区。
- 标题为空或省略时使用 `新会话`。
- 新会话 `archived` 为 `false`。
- 返回 `201 { "session": SessionMeta }`。

### `GET /v2/sessions/{id}`

返回：

```json
{
  "session": SessionMeta,
  "status": "idle",
  "snapshot": {}
}
```

`snapshot` 是 hibo@0.4.2 的 `SessionSnapshot` 原样对象：

```json
{
  "turns": [
    {
      "turn_id": "t_xxx",
      "status": "completed",
      "text": "...",
      "usage": {"input_tokens": 10, "output_tokens": 3}
    }
  ],
  "blocked": null
}
```

`blocked` 非空时为 `{"turn_id","code","message","retryable"}`。Host 不可用时 `status` 为 `unknown`，`snapshot` 为 `null`，HTTP 仍返回 `200`。

### `PATCH /v2/sessions/{id}`

请求体：`{"title":"新标题","archived":true}`，两项至少给一项。

- `title` 去除首尾空白后必须非空，最长 200 字符。非法标题在查询会话是否存在之前返回 `400 invalid_request`。
- `archived` 为布尔值：`true` 归档并隐藏，`false` 取消归档。
- 归档只改元数据，不中断运行中的 Turn。
- 返回 `200 { "session": SessionMeta }`。

### `DELETE /v2/sessions/{id}`

- 直接调用 hibo `delete()` 终止该会话的运行并清理执行数据，然后删除元数据文件；不等待 Turn 取消。
- 成功返回 `204`，无响应体。
- 元数据不存在也返回 `204`。
- hibo 返回 `not_found` 时仍删除元数据；Host 不可用等其他错误保留元数据并返回对应错误。
- 共享记忆不删除。

### `POST /v2/sessions/{id}/messages`

请求体：

```json
{
  "clientId": "调用方冻结的幂等 ID",
  "text": "用户文本",
  "attachmentIds": ["att_xxx"],
  "delivery": "steer"
}
```

- `clientId` 必填，非空字符串，最长 200 字符。
- `text` 可省略，默认为空字符串。
- `attachmentIds` 可省略。每项为非空字符串。
- `delivery` 可省略，默认 `steer`。取值：`steer`、`interrupt`、`next_turn`。
- `text` 去除首尾空白后为空且没有附件时返回 `400 invalid_request`。
- 服务端在文本前追加工作目录上下文：`[当前工作目录：<workingDirectory>]\n<text>`。工作目录上下文不参与空输入判断。
- 同一会话同一 `clientId`、相同输入返回同一回执。输入不同返回 `409 idempotency_conflict`。
- 返回 `202`，响应体为 hibo `MessageReceipt`：

```json
{"message_id":"m_xxx","seq":1}
```

### `POST /v2/sessions/{id}/cancel`

请求体可省略。返回 `202`：

```json
{"sessionId":"s_xxx","status":"running"}
```

`status` 取值：`running`、`canceled`、`completed`、`failed`、`idle`。

### `POST /v2/sessions/{id}/resume`

请求体可省略。返回 `202`：

```json
{"sessionId":"s_xxx","accepted":true}
```

### `GET /v2/sessions/{id}/events`

查询参数：

- `after`：非负整数，默认 `0`。只返回事件序号 `seq` 大于 `after` 的持久事件。
- `turnId`：可选。只返回指定 Turn 的事件。
- `limit`：可选，1 到 200 的整数。提供 `limit` 或 `before` 时进入历史分页 JSON 模式。
- `before`：可选，非负整数事件序号。只返回 `seq` 小于 `before` 的事件；省略时取当前会话最新一页。
- 分页参数不能与 `after` 或 `turnId` 同时使用，也不能配合 `Accept: text/event-stream`。非法参数返回 `400 invalid_request`。
- 除 `after`、`turnId`、`before` 与 `limit` 外的查询参数返回 `400 invalid_request`。除 `GET /v2/attachments/content` 接受 `artifact` 与 `GET /v2/fs/directories` 接受 `path` 外，其他路由不接受查询参数。

按 `Accept` 选择表示：

- `Accept: text/event-stream`：返回 SSE。连接建立后发送持久事件回放，再追加实时事件（模型增量与工具输出增量）。每 15 秒发送 `: ping` 注释。Host 重启、服务停止或客户端断开时连接关闭。
- 其他 `Accept`：返回 JSON：

```json
{
  "nextCursor": "5",
  "events": [
    {
      "seq": 5,
      "type": "turn.ended",
      "ts": "2026-12-17T03:00:01.000Z",
      "turn_id": "t_xxx",
      "data": {}
    }
  ]
}
```

分页 JSON 模式返回按事件序号升序的一页事件，并附加布尔字段 `hasMore`。页首对齐到 `message.accepted` 或 `turn.started` 边界，不把一条用户消息与对应 Turn 拆到两页；单页不足以覆盖完整 Turn 时按完整 Turn 返回。`nextCursor` 为页尾事件序号（字符串），客户端从该序号继续 SSE。没有 `before` 时取会话最新一页；服务在内存中按会话有界缓存公共事件并用 `after` 增量刷新，`before` 超出缓存覆盖范围时重新从 Host 读取。`limit` 默认 `50`，空字符串参数返回 `400 invalid_request`。

SSE 帧只使用默认事件类型：

```text
data: {"seq":1,"type":"...","ts":"...","turn_id":"...","data":{}}

```

事件信封沿用 hibo@0.4.2 公共事件。`model.delta` 与 `tool.output.delta` 为实时增量：`seq` 为 `null`，不持久化、不重放，也不出现在历史分页 JSON 中。`tool.output.delta` 的 `data` 包含 `turn_id`、`step`、`call_id`、`stream`（`stdout` 或 `stderr`）与 `text`；客户端按 `turn_id`、`step`、`call_id`、`stream` 归属，并按到达顺序拼接 `text`。同一 `call_id` 的增量先于其 `tool.result`，`tool.result` 之后不再发送该调用的增量。`tool.result` 的 `data.preview` 由 hibo Host 完成平台解码，服务原样转发。`turn.ended` 的 `data` 直接包含 `status`、`text`、`usage` 以及可选的 `reason`、`code`、`message`。

### `GET /v2/attachments/content`

查询参数：`artifact` 为必填，值是消息事件 `message.accepted` 的 `attachments` 项中 `artifact` 字段的绝对路径。服务只读打开位于当前 home 的 `data/attachments/` 目录内的真实文件；目录外路径、符号链接逃逸或非文件路径返回 `400 invalid_request`；文件不存在返回 `404 not_found`。响应体为文件字节，`Content-Type` 按扩展名推断，`Cache-Control: no-store`。

### `POST /v2/attachments/open`

请求体：`{"artifact":"<artifact 绝对路径>"}`。服务校验路径与 `GET /v2/attachments/content` 相同，然后用系统默认程序打开该文件。成功返回 `200 {"opened":true}`；路径非法返回 `400 invalid_request`；文件不存在返回 `404 not_found`。

### `POST /v2/attachments`

请求头：

- `Content-Type`：媒体类型。缺省 `application/octet-stream`。
- `X-File-Name`：显示名。缺省 `attachment`。文件名为空时使用 `attachment`。
- `X-File-Name-Encoding`：可选。值为 `uri-component` 时，把 `X-File-Name` 按 `encodeURIComponent` 的结果解码为 UTF-8 显示名。非法转义保留原字符串。缺省或取其他值时，`X-File-Name` 原样作为显示名。该头用于浏览器发送非 ASCII 文件名。

请求体是原始字节。上限 32 MiB。非空请求体必填。返回 `201`：

```json
{
  "id": "att_xxx",
  "name": "notes.txt",
  "media_type": "text/plain",
  "size": 12
}
```

### `POST /v2/host/restart`

请求体可省略。

- 如果有任意会话存在运行中 Turn 或阻塞，返回 `409 busy`。
- 无运行中 Turn 或阻塞时重启唯一 hibo Host。当前 SSE 连接关闭，客户端用快照加事件序号重连。
- 成功返回 `200`，响应体与 `GET /v2/info` 相同。
- Host 不可用时也可调用，用于恢复 Host。

### `POST /v2/service/stop`

请求体可省略。返回 `202`：

```json
{"status":"stopping"}
```

- 响应完成后本地服务按序停机：关闭 HTTP 服务、停止 hibo Host、删除本实例的 `service.json` 与 `service.lock`。
- 运行中的 Turn 会被中断。hibo 持久化数据保留，下次启动时恢复。
- 客户端以“服务 PID 已退出，且 `service.json`、`service.lock`、hibo `api.json` 已删除”作为停机完成证据。`/health` 连接失败只证明 HTTP 监听已关闭，不能单独作为完成证据。`hips stop` 按此规则等待；等待超时或文件残留时返回失败。

## 5. 路径与查询校验

- `{id}` 解码后必须匹配 `^[A-Za-z0-9_-]{1,128}$`。否则返回 `400 invalid_request`。
- 未知请求体字段返回 `400 invalid_request`。未知查询参数返回 `400 invalid_request`。
- Web 静态入口只接受 `GET` 且不接受查询参数。非 GET 先鉴权：无 token 返回 `401 unauthorized`，有 token 返回 `405 method_not_allowed`。
- 未知路由返回 `404 not_found`。已知路径但方法不支持返回 `405 method_not_allowed`。
- 非 GET 的 `/health` 先鉴权：无 token 返回 `401 unauthorized`，有 token 返回 `405 method_not_allowed`。
- 路径百分号解码失败返回 `400 invalid_request`。

## 6. 幂等与顺序

- 消息提交以 `(sessionId, clientId)` 幂等。重试必须复用同一个 `clientId`。
- `cancel`、`resume`、`DELETE`、`HostManager.restart` 和服务停止都可由客户端安全重试。
- 会话元数据写入使用同目录临时文件加 rename。
- 删除会话直接清 hibo 执行数据，再删元数据。hibo 删除失败（`not_found` 除外）时保留元数据。
- 工作区记录写入使用同目录临时文件加 rename。

## 7. 安全边界

- 服务只绑定回环地址，用服务 token 鉴权。
- hibo Host 只监听回环地址且不要求请求认证；本 API 不暴露 Host 访问地址之外的内部信息。
- 模型 `api_key` 不通过本 API 暴露。
- hibo 工具以当前系统用户权限执行。工作目录不是权限边界。

## 8. 版本演进

- 路径前缀 `/v2` 是当前合同主版本，发现文件与 `GET /health` 的 `protocol` 为 `2`。
- 破坏性合同变更必须提升路径前缀主版本，不在同一主版本内改变既有字段形状或语义。
- 新版本不提供旧字段兼容映射，旧版路径前缀返回 `404 not_found`。
