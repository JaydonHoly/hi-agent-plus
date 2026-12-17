# hi-agent-plus

基于 `hibo@0.1.0` 的单机通用智能体：本地服务 + CLI。

当前阶段只实现本地服务底座与 CLI。Web 页面尚未实现。

## 环境要求

- Node.js 22 及以上。
- Windows x64 或 Linux x64。
- 用户级 npm 配置中有公司 Nexus 仓库的认证 token：

```ini
//nexus.bjgongruan.com/repository/npm-hosted/:_authToken=<token>
```

`hibo`、`hibo-win32-x64`、`hibo-linux-x64` 在 `package.json` 中来自公司 Nexus 的 tarball 地址。`typescript`、`@types/node` 从默认 npm registry 安装。

## 安装与构建

```sh
npm install
npm run build
```

构建产物在 `dist/`。可以用 `npm link` 注册全局 `hips` 命令，或直接调用 `node dist/cli/main.js`。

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

# 5. 前台启动本地服务（可选）
hips serve

# 6. 停止后台本地服务及其 hibo Host
hips stop
```

`hips init` 写入唯一 `config.toml`。配置含明文 `api_key`，不要提交到版本库。修改模型、提示词、工具权限或 `skills/` 后，执行 `hips restart` 使唯一 hibo Host 重新加载。

## 命令

| 命令 | 说明 |
| --- | --- |
| `hips init` | 创建 `.hips` 目录布局并写入模型配置 |
| `hips serve` | 前台启动本地服务 |
| `hips run <text...>` | 提交一次任务，流式输出助手文本 |
| `hips chat` | 交互式多轮会话 |
| `hips sessions` | 列出会话 |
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
├── skills/                     # 共享 Skills，hibo 启动时读取
├── workspace/                  # 默认工作目录
├── data/                       # hibo 执行数据与唯一共享记忆（应用不直接读写）
├── logs/agent.log              # hibo 日志
├── logs/app.log                # 本地服务日志
├── run/api.json                # hibo Host 发现文件
├── run/agent.lock              # hibo Host 单实例锁
├── run/service.json            # 本地服务发现文件
├── run/service.lock            # 当前实例记录（pid/token）；单实例由 OS 通道保证
└── app/session-meta/
    └── <session-id>.json       # 会话标题、工作目录、时间戳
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
- 不做模型协议适配、自定义工具和 hibo 源码改动。
- Web 前端未实现。
- `hibo@0.1.0` 平台包只支持 win32-x64 与 linux-x64。
