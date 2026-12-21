---
description: "Tool-call approval gate that routes configured tool calls through the approval seam before they run, for users and maintainers choosing, configuring, or debugging the plugin."
kind: "package-reference"
---

# @deepseek-ai/dsh-approval-gate

English | [中文](README.zh.md)

## Summary

Tool-call approval gate: a single `tools/pre-execute` listener returns `{ kind: 'ask' }` for the tool names it is configured to cover, so the `dsh-tools` registry routes the call through the approval seam (`ctx.approval`) and only proceeds on `allowed-once` — every other outcome (rejected / cancelled / unavailable) denies the call **before anything executes**. Uncovered tool calls delegate unchanged and never prompt a human.

It **ships inert**: the default `include` is empty, so nothing is gated until a deployment names the state-changing tools it wants behind approval.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount this guard when a named set of tools must reach a human before they run. The common path is to list those tools in `include` and leave every other call unattended.

### When to choose it

Choose this guard when only specific tools need a human grant and the rest of the session should proceed unattended. Choose a [permission preset](../../interaction/permission-presets/README.md) instead when every call in the session shares one policy: this guard names tools, it does not classify their effects. It also requires a composed approval service — without one, a covered call fails closed to deny rather than running.

### Minimal configuration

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

| Field | Default | Meaning |
|---|---|---|
| `include` | `[]` | `*`-wildcard tool-name patterns whose calls require approval; empty gates nothing (the plugin is inert). Patterns match tool names at call time, not registry entries, so a pattern for a not-yet-mounted tool stays dormant. |
| `exclude` | `[]` | Tool-name patterns transparent to the gate (neither prompted nor blocked); wins over `include` and every rule. |
| `reason` | `This tool call is configured to require explicit approval before it runs.` | Model-visible explanation surfaced on the approval prompt for a covered call no rule matches. |
| `rules` | `[]` | Ordered per-pattern reasons. Each rule's `include` also gates its tools, so a rule needs no matching top-level `include`; the first rule whose pattern matches the call supplies its `reason`. A rule whose `include` names no pattern fails at load. |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-approval-gate) is the exhaustive source for every accepted field.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

A function/namespace plugin (`name` / `Config` / `apply`), not a service. It registers no tool and exposes no service — it consumes the `tools/pre-execute` waterfall that the `dsh-tools` registry always provides and returns a decision for covered tools.

For a **covered** tool the listener returns `{ kind: 'ask', reason }` — the first matching rule's reason, else the top-level `reason` — short-circuiting the waterfall. The registry's `serviceAsk` (in `dsh-tools`) then calls `ctx.approval.request(...)` and maps the outcome one-to-one: `allowed-once` proceeds to dispatch, while `rejected` / `cancelled` / `unavailable` deny with distinct model-facing reasons (e.g. `the user rejected tool "<name>"`). If no `ApprovalService` is composed, or the call has no agent, the ask fails closed to deny — a gated tool never runs without an explicit grant.

For an **uncovered** tool the listener calls `next()` and the registry's default `allow` (or a later pre-execute listener) decides; no human is prompted.

The gate is enforced at the operation that makes it: `ask` is returned in `tools/pre-execute`, before dispatch, so it cannot be bypassed by an alternate dispatch path.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: `Config` schema and the `tools/pre-execute` gate |
| — | No runtime invariant companion is published; the gate is private to one `tools/pre-execute` listener and exposes no package-owned event or snapshot that an independent companion can observe. |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the tools waterfall to the approval seam and the guard family.

- [Tools subsystem reference](../../../docs/subsystems/tools.md) — the `tools/pre-execute` waterfall and the decision shapes this gate returns.
- [Tool registry package](../../core/tools/README.md) — the registry that dispatches the waterfall and turns an ask into an approval request.
- [Approval service](../../interaction/user-approval/README.md) — the seam that resolves an ask into a human decision and its outcome.
- [Permission presets](../../interaction/permission-presets/README.md) — the session-wide policy alternative when every call shares one rule.
- [guard group map](../README.md) — the sibling guard packages and the loop-hygiene family.

-----

<a id="model-experience"></a>
## Model Experience

### Conditional tool result

#### What the model sees

This plugin adds no prompt or schema. For a covered tool it inserts an approval question before execution; on `allowed-once` the real tool result passes through unchanged, and on denial the model sees one small `Error:` result (the registry's `deny` reason, e.g. a user rejection or a missing approval channel).

#### Token effect

Zero tokens on uncovered and approved calls. A denial adds one small retained error result (and the approval/q&a exchange is a human interaction, not model context). No tool schema is altered, so the model's tool inventory is unchanged.

#### KV Cache effect

Append-only. The approval question and outcome are logged as session audit events (`approval/asked` / `approval/decided`), which are **never** part of the model transcript; the model learns the approval context only through the runtime-context snapshot and switch notices, so existing KV-cache entries are not invalidated.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Tool-call enforcement only** — the seam is `tools/pre-execute`, so only registry-dispatched tool calls can be gated. MCP resources and prompts have no harness consumer and are not gateable.
- **Requires an agent in an open turn** — `ctx.approval.request` rejects when no turn is open, and an agent-less execution fails closed to deny; a gated call from outside the agent loop cannot be granted.
- **Ships inert, opts in per deployment** — the default `include` is empty, so the plugin gates nothing out of the box; a deployment must name its own state-changing tools in `include` (the base composition ships it inert).

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>