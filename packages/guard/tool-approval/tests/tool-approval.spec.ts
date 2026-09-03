/**
 * Coverage for @deepseek-ai/dsh-tool-approval. Exercises the real
 * `tools/pre-execute` -> approval seam path: the ship-inert default gates
 * nothing, and a configured `include` turns `ask` for the covered tool so only
 * a composed answerer's `allowed-once` lets it through — uncovered tools
 * delegate without prompting a human.
 */

import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineContentToolFixture, type ToolExecutionResult, type ToolExecutionInput } from '@deepseek-ai/dsh-tools'
import SessionStore, { Session, SessionId } from '@deepseek-ai/dsh-session'
import ApprovalService, { type ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type { Agent } from '@deepseek-ai/dsh-agent'
import * as toolApproval from '@deepseek-ai/dsh-tool-approval'

const GATED = 'mcp__netops__set_interface_description'
const NONGATED = 'mcp__netops__get_interfaces'

/** Mount the registry, approval seam, and the gate with an optional config override. */
async function setup(overrides?: Parameters<typeof toolApproval.apply>[1]) {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(SessionStore)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(ApprovalService)
  await ctx.plugin(toolApproval, overrides)
  return ctx
}

let sessionSeq = 0

/** A real session with an open turn, so `approval.request` accepts the ask. */
function agentOf(ctx: Context): { agent: Agent; session: Session } {
  sessionSeq += 1
  const session = ctx.sessions.create(SessionId(`tool-approval-s${sessionSeq}`))
  session.append('turn/start', { turn: 1 })
  return { agent: { session } as unknown as Agent, session }
}

/** Register a tool that records every invocation. */
function registerTool(ctx: Context, name: string, executed: { value: boolean }): void {
  ctx.tools.register(defineContentToolFixture({
    name, description: 'fixture', parameters: {},
    async execute() { executed.value = true; return [{ type: 'text' as const, text: 'ran' }] },
  }))
}

/** Run one tool call and drive the approval ask: 'allow' grants, 'reject'/'unavailable' deny, 'none' composes no answerer. */
async function run(
  ctx: Context,
  name: string,
  outcome: 'allow' | 'reject' | 'unavailable' | 'none',
): Promise<{ result: ToolExecutionResult; asked: boolean }> {
  let asked = false
  if (outcome !== 'none') {
    const answer: ApprovalOutcome = outcome === 'allow' ? 'allowed-once' : outcome === 'reject' ? 'rejected' : 'unavailable'
    ctx.on('approval/request', () => { asked = true; return Promise.resolve<ApprovalOutcome>(answer) })
  }
  const { agent } = agentOf(ctx)
  const result = await ctx.tools.execute({
    callId: ToolCallId('c1'), name, arguments: {}, signal: new AbortController().signal, agent,
  } as ToolExecutionInput)
  return { result, asked }
}

const GATE_ON_NETOPS = { include: [GATED], reason: 'change interface description' }

describe('tool-approval gate', () => {
  it('ships inert by default: an empty include gates nothing', async () => {
    const ctx = await setup()
    const executed = { value: false }
    registerTool(ctx, GATED, executed)
    const { result, asked } = await run(ctx, GATED, 'allow')
    expect(asked).toBe(false)
    expect(executed.value).toBe(true)
    expect(result.isError).toBe(false)
  })

  it('a configured include asks for the netops setter and allows once', async () => {
    const ctx = await setup(GATE_ON_NETOPS)
    const executed = { value: false }
    registerTool(ctx, GATED, executed)
    const { result, asked } = await run(ctx, GATED, 'allow')
    expect(asked).toBe(true)
    expect(executed.value).toBe(true)
    expect(result.isError).toBe(false)
  })

  it('a rejection denies the call before the tool runs', async () => {
    const ctx = await setup(GATE_ON_NETOPS)
    const executed = { value: false }
    registerTool(ctx, GATED, executed)
    const { result, asked } = await run(ctx, GATED, 'reject')
    expect(asked).toBe(true)
    expect(executed.value).toBe(false)
    expect(result.isError).toBe(true)
    expect(result.content).toEqual([{ type: 'text', text: 'Error: the user rejected tool "mcp__netops__set_interface_description"' }])
  })

  it('an unavailable approval channel fails closed (deny, tool never runs)', async () => {
    const ctx = await setup(GATE_ON_NETOPS)
    const executed = { value: false }
    registerTool(ctx, GATED, executed)
    const { result, asked } = await run(ctx, GATED, 'unavailable')
    expect(asked).toBe(true)
    expect(executed.value).toBe(false)
    expect(result.isError).toBe(true)
  })

  it('with no composed answerer the ask fails closed without a tool run', async () => {
    const ctx = await setup(GATE_ON_NETOPS)
    const executed = { value: false }
    registerTool(ctx, GATED, executed)
    const { result, asked } = await run(ctx, GATED, 'none')
    expect(asked).toBe(false)
    expect(executed.value).toBe(false)
    expect(result.isError).toBe(true)
  })

  it('an uncovered tool delegates without prompting a human', async () => {
    const ctx = await setup(GATE_ON_NETOPS)
    const executed = { value: false }
    registerTool(ctx, NONGATED, executed)
    const { result, asked } = await run(ctx, NONGATED, 'allow')
    expect(asked).toBe(false)
    expect(executed.value).toBe(true)
    expect(result.isError).toBe(false)
  })

  it('a custom include gates a different tool and leaves the default uncovered', async () => {
    const ctx = await setup({ include: ['mcp__mgmt__reboot'], reason: 'reboot?', exclude: [] })
    const rebootExecuted = { value: false }
    const netopsExecuted = { value: false }
    registerTool(ctx, 'mcp__mgmt__reboot', rebootExecuted)
    registerTool(ctx, GATED, netopsExecuted)
    const gated = await run(ctx, 'mcp__mgmt__reboot', 'allow')
    const open = await run(ctx, GATED, 'allow')
    expect(gated.asked).toBe(true)
    expect(rebootExecuted.value).toBe(true)
    expect(open.asked).toBe(false)
    expect(netopsExecuted.value).toBe(true)
  })

  it('an exclude wins over include for the same tool name', async () => {
    const ctx = await setup({ include: [GATED], exclude: [GATED] })
    const executed = { value: false }
    registerTool(ctx, GATED, executed)
    const { result, asked } = await run(ctx, GATED, 'allow')
    expect(asked).toBe(false)
    expect(executed.value).toBe(true)
    expect(result.isError).toBe(false)
  })
})
