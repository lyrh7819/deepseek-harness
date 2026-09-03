# dsh-tool-approval

[English](README.md) | 中文

工具调用的审批闸门：一个 `tools/pre-execute` 监听器，对配置覆盖的工具名返回 `{ kind: 'ask' }`，使 `dsh-tools` 注册表把该调用路由到审批缝（`ctx.approval`），仅当 `allowed-once` 才继续——其余所有结果（rejected / cancelled / unavailable）都会在**任何执行发生之前**拒绝该调用。未被覆盖的工具调用原样委派，绝不会打扰用户。

它**默认惰性**：默认 `include` 为空，直到某个部署在 `include` 中指明其状态变更工具，否则不拦截任何工具。

## 插件（命名空间：`tool-approval`）

这是一个函数/命名空间插件（`name` / `Config` / `apply`），不是服务。它不注册工具、不暴露服务——它消费 `dsh-tools` 注册表始终提供的 `tools/pre-execute` 瀑布，并对覆盖的工具返回决策。

一个按需启用的示例（web profile 用它门控 netops MCP 的设置器）：

```yaml
- id: tool-approval
  name: '@deepseek-ai/dsh-tool-approval'
  config:
    include: ['mcp__netops__set_interface_description']
    reason: 'This call changes a network device interface description. Confirm before it reaches the device.'
```

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `include` | `[]` | 需要审批的 `*` 通配工具名模式；留空则什么都不拦截（插件惰性）。模式在调用时匹配工具名而非注册表条目，所以对尚未挂载工具的匹配保持静默。 |
| `exclude` | `[]` | 对闸门透明的工具名模式（既不提示也不拦截）；优先于 `include`。 |
| `reason` | `This tool call is configured to require explicit approval before it runs.` | 审批提示中向模型展示的解释。 |

### 行为

对**被覆盖**的工具，监听器返回 `{ kind: 'ask', reason }`，短路瀑布。注册表的 `serviceAsk`（位于 `dsh-tools`）随后调用 `ctx.approval.request(...)` 并一对一映射结果：`allowed-once` 继续派发，而 `rejected` / `cancelled` / `unavailable` 以各自不同的模型可见原因拒绝（例如 `the user rejected tool "<name>"`）。若未组合 `ApprovalService`，或调用没有 agent，则 `ask` 失败关闭为拒绝——被覆盖的工具没有显式授权就永远不会运行。

对**未被覆盖**的工具，监听器调用 `next()`，由注册表的默认 `allow`（或后续的 pre-execute 监听器）决定；不会提示用户。

该闸门在产生决策的那一处强制执行：`ask` 在 `tools/pre-execute`、派发之前返回，因此无法通过其他派发路径绕过。

## 模型体验

### 条件式工具结果

该插件不新增提示或 schema。对被覆盖的工具，它在执行前插入一个审批提问；`allowed-once` 时真实工具结果原样通过，拒绝时模型只看到一个小巧的 `Error:` 结果（注册表的拒绝原因，例如用户拒绝或缺少审批通道）。

### Token 影响

未被覆盖与被批准的调用零新增 token。拒绝时新增一个保留的小错误结果（审批/问答是人工交互，不进入模型上下文）。由于不改变工具 schema，模型的工具清单不变。

### KV Cache 影响

仅追加。审批提问与结果作为会话审计事件（`approval/asked` / `approval/decided`）记录，**绝不**进入模型转写；模型仅通过运行时上下文快照与切换通知感知审批上下文，因此不会使已有 KV-cache 条目失效。

## 已知限制与待办

- **仅限工具调用**——缝是 `tools/pre-execute`，只能拦截注册表派发的工具调用。MCP 的 resources 与 prompts 没有 harness 消费方，无法拦截。
- **需要处于开放回合的 agent**——`ctx.approval.request` 在无开放回合时拒绝；无 agent 的执行失败关闭为拒绝；脱离 agent 循环的被覆盖调用无法被授权。
- **默认惰性、按部署启用**——默认 `include` 为空，开箱不拦截任何工具；部署必须在 `include` 中指明自己的状态变更工具（基座组合将其设为惰性，web profile 为 netops 设置器启用）。
