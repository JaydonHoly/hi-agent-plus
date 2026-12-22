# 防御规则

## 1. 适用范围

本文件记录已实际发生过的阻塞性缺陷所对应的预防规则。每条规则只写适用条件、约束和失败语义。

## 2. hibo SDK 事件流与中止信号

**适用条件**：使用 `hibo@0.4.2` 的 `Session.events({ signal })` 或类似异步生成器流式读取事件，并在消费方挂起或等待时中止 `AbortSignal`。

**约束**：

- 不把 `AbortSignal` 直接传给 `hibo` SDK 的 `Session.events()`。
- 需要代理 hibo 事件流时，由服务直接请求 hibo Host 的 SSE 路由：
  - 会话事件：`GET /sessions/{id}/events?after=<seq>`
  - Turn 过滤：同一路由加 `turn_id=<turnId>` 查询参数
- Host 不提供请求认证，请求只带 `Accept: text/event-stream`。
- 使用带 `AbortSignal` 的 `fetch` 读取响应体。在生成器的 `finally` 中等待 `reader.cancel()` 并捕获其拒绝。
- 外部中止（客户端断开、Host 代次中止）只通过中止该 `fetch` 或其 signal 结束流；调用方把流结束视为连接关闭，不视为 Turn 终态。客户端用快照和事件序号重连。
- 错误传播只把“未中止的网络/协议错误”映射为服务错误。已中止的流静默结束。

**失败语义**：违反本规则会在 Node.js 22 下产生未处理的 `AbortError` 拒绝。服务进程退出，HTTP/SSE 全部中断。
