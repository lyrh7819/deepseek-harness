# dsh-tool-approval

English | [中文](README.zh.md)

Tool-call approval gate: a single `tools/pre-execute` listener returns `{ kind: 'ask' }` for the tool names it is configured to cover, so the `dsh-tools` registry routes the call through the approval seam (`ctx.approval`) and only proceeds on `allowed-once` — every other outcome (rejected / cancelled / unavailable) denies the call **before anything executes**. Uncovered tool calls delegate unchanged and never prompt a human.

It **ships inert**: the default `include` is empty, so nothing is gated until a deployment names the state-changing tools it wants behind approval.

## Plugin (namespace: `tool-approval`)

A function/namespace plugin (`name` / `Config` / `apply`), not a service. It registers no tool and exposes no service — it consumes the `tools/pre-execute` waterfall that the `dsh-tools` registry always provides and returns a decision for covered tools.

An opt-in example (the web profile gates the netops MCP setter):

```yaml
- id: tool-approval
  name: '@deepseek-ai/dsh-tool-approval'
  config:
    include: ['mcp__netops__set_interface_description']
    reason: 'This call changes a network device interface description. Confirm before it reaches the device.'
```

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `include` | `[]` | `*`-wildcard tool-name patterns whose calls require approval; empty gates nothing (the plugin is inert). Patterns match tool names at call time, not registry entries, so a pattern for a not-yet-mounted tool stays dormant. |
| `exclude` | `[]` | Tool-name patterns transparent to the gate (neither prompted nor blocked); wins over `include`. |
| `reason` | `This tool call is configured to require explicit approval before it runs.` | Model-visible explanation surfaced on the approval prompt. |

### Behavior

For a **covered** tool the listener returns `{ kind: 'ask', reason }`, short-circuiting the waterfall. The registry's `serviceAsk` (in `dsh-tools`) then calls `ctx.approval.request(...)` and maps the outcome one-to-one: `allowed-once` proceeds to dispatch, while `rejected` / `cancelled` / `unavailable` deny with distinct model-facing reasons (e.g. `the user rejected tool "<name>"`). If no `ApprovalService` is composed, or the call has no agent, the ask fails closed to deny — a gated tool never runs without an explicit grant.

For an **uncovered** tool the listener calls `next()` and the registry's default `allow` (or a later pre-execute listener) decides; no human is prompted.

The gate is enforced at the operation that makes it: `ask` is returned in `tools/pre-execute`, before dispatch, so it cannot be bypassed by an alternate dispatch path.

## Model Experience

### Conditional tool result

This plugin adds no prompt or schema. For a covered tool it inserts an approval question before execution; on `allowed-once` the real tool result passes through unchanged, and on denial the model sees one small `Error:` result (the registry's `deny` reason, e.g. a user rejection or a missing approval channel).

### Token effect

Zero tokens on uncovered and approved calls. A denial adds one small retained error result (and the approval/q&a exchange is a human interaction, not model context). No tool schema is altered, so the model's tool inventory is unchanged.

### KV Cache effect

Append-only. The approval question and outcome are logged as session audit events (`approval/asked` / `approval/decided`), which are **never** part of the model transcript; the model learns the approval context only through the runtime-context snapshot and switch notices, so existing KV-cache entries are not invalidated.

## Known Limitations and Deferred Work

- **Tool-call enforcement only** — the seam is `tools/pre-execute`, so only registry-dispatched tool calls can be gated. MCP resources and prompts have no harness consumer and are not gateable.
- **Requires an agent in an open turn** — `ctx.approval.request` rejects when no turn is open, and an agent-less execution fails closed to deny; a gated call from outside the agent loop cannot be granted.
- **Ships inert, opts in per deployment** — the default `include` is empty, so the plugin gates nothing out of the box; a deployment must name its own state-changing tools in `include` (the base composition ships it inert, the web profile opts it in for the netops setter).
