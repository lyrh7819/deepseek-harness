---
description: "工具调用的审批闸门：让配置覆盖的工具调用在执行前经过审批缝，供选择、配置或排查该插件的用户与维护者阅读。"
kind: "package-reference"
---

# @deepseek-ai/dsh-approval-gate

[English](README.md) | 中文

## 概述

工具调用的审批闸门：一个 `tools/pre-execute` 监听器，对配置覆盖的工具名返回 `{ kind: 'ask' }`，使 `dsh-tools` 注册表把该调用路由到审批缝（`ctx.approval`），仅当 `allowed-once` 才继续——其余所有结果（rejected / cancelled / unavailable）都会在**任何执行发生之前**拒绝该调用。未被覆盖的工具调用原样委派，绝不会打扰用户。

它**默认惰性**：默认 `include` 为空，直到某个部署在 `include` 中指明其状态变更工具，否则不拦截任何工具。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

当一组具名工具必须在执行前经过人工确认时挂载这个 guard。常用路径是把这些工具列进 `include`，其余调用保持无人值守。

### 何时选择

当只有特定工具需要人工授权、而会话其余部分应无人值守地放行时，选择这个 guard。若整个会话的每次调用共用同一套策略，应改用[权限预设](../../interaction/permission-presets/README.zh.md)：本 guard 按工具名工作，不对调用的实际影响做风险分类。它还需要组合好审批服务——没有审批服务时，被覆盖的调用会失败关闭为拒绝，而不是照常执行。

### 最小配置

```yaml
- id: approval-gate
  name: '@deepseek-ai/dsh-approval-gate'
  config:
    include: ['mcp__ops__restart_service']
    reason: 'This call restarts a running service. Confirm the target before it runs.'
    rules:
      - include: ['mcp__ops__reboot_host']
        reason: 'Rebooting interrupts every service on the host. Confirm the target before it reboots.'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `include` | `[]` | 需要审批的 `*` 通配工具名模式；留空则什么都不拦截（插件惰性）。模式在调用时匹配工具名而非注册表条目，所以对尚未挂载工具的匹配保持静默。 |
| `exclude` | `[]` | 对闸门透明的工具名模式（既不提示也不拦截）；优先于 `include` 与所有规则。 |
| `reason` | `This tool call is configured to require explicit approval before it runs.` | 对没有任何规则匹配的被覆盖调用，在审批提示中向模型展示的解释。 |
| `rules` | `[]` | 有序的按模式文案。每条规则的 `include` 同时覆盖其工具，因此规则无需顶层 `include` 配合；第一条匹配该调用的规则提供 `reason`。`include` 未给出任何模式的规则会在加载时失败。 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-approval-gate)是每个受支持字段的穷举来源。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

这是一个函数/命名空间插件（`name` / `Config` / `apply`），不是服务。它不注册工具、不暴露服务——它消费 `dsh-tools` 注册表始终提供的 `tools/pre-execute` 瀑布，并对覆盖的工具返回决策。

对**被覆盖**的工具，监听器返回 `{ kind: 'ask', reason }`——第一条匹配规则的原因，没有则用顶层 `reason`——短路瀑布。注册表的 `serviceAsk`（位于 `dsh-tools`）随后调用 `ctx.approval.request(...)` 并一对一映射结果：`allowed-once` 继续派发，而 `rejected` / `cancelled` / `unavailable` 以各自不同的模型可见原因拒绝（例如 `the user rejected tool "<name>"`）。若未组合 `ApprovalService`，或调用没有 agent，则 `ask` 失败关闭为拒绝——被覆盖的工具没有显式授权就永远不会运行。

对**未被覆盖**的工具，监听器调用 `next()`，由注册表的默认 `allow`（或后续的 pre-execute 监听器）决定；不会提示用户。

该闸门在产生决策的那一处强制执行：`ask` 在 `tools/pre-execute`、派发之前返回，因此无法通过其他派发路径绕过。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：`Config` schema 与 `tools/pre-execute` 闸门 |
| — | 不发布运行时不变式伴生入口；该闸门私有于一个 `tools/pre-execute` 监听器，不公开任何可供独立伴生入口观察的包自有事件或快照。 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面。它们从工具瀑布逐步进入审批缝与 guard 家族。

- [工具子系统参考](../../../docs/subsystems/tools.zh.md)——`tools/pre-execute` 瀑布与本闸门返回的决策形态。
- [工具注册表包](../../core/tools/README.zh.md)——派发瀑布并把 ask 转成审批请求的注册表。
- [审批服务](../../interaction/user-approval/README.zh.md)——把 ask 解析为人工决策及其结果的缝。
- [权限预设](../../interaction/permission-presets/README.zh.md)——当每次调用共用一套规则时的会话级策略替代方案。
- [guard 分组地图](../README.zh.md)——同组 guard 包与循环卫生家族。

-----

<a id="model-experience"></a>
## 模型体验

### 条件式工具结果

#### 模型看到什么

该插件不新增提示或 schema。对被覆盖的工具，它在执行前插入一个审批提问；`allowed-once` 时真实工具结果原样通过，拒绝时模型只看到一个小巧的 `Error:` 结果（注册表的拒绝原因，例如用户拒绝或缺少审批通道）。

#### Token 影响

未被覆盖与被批准的调用零新增 token。拒绝时新增一个保留的小错误结果（审批/问答是人工交互，不进入模型上下文）。由于不改变工具 schema，模型的工具清单不变。

#### KV Cache 影响

仅追加。审批提问与结果作为会话审计事件（`approval/asked` / `approval/decided`）记录，**绝不**进入模型转写；模型仅通过运行时上下文快照与切换通知感知审批上下文，因此不会使已有 KV-cache 条目失效。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **仅限工具调用**——缝是 `tools/pre-execute`，只能拦截注册表派发的工具调用。MCP 的 resources 与 prompts 没有 harness 消费方，无法拦截。
- **需要处于开放回合的 agent**——`ctx.approval.request` 在无开放回合时拒绝；无 agent 的执行失败关闭为拒绝；脱离 agent 循环的被覆盖调用无法被授权。
- **默认惰性、按部署启用**——默认 `include` 为空，开箱不拦截任何工具；部署必须在 `include` 中指明自己的状态变更工具（基座组合将其设为惰性）。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>