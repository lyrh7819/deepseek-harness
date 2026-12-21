/**
 * Coverage for @deepseek-ai/dsh-approval-gate. Exercises the real
 * `tools/pre-execute` -> approval seam path: the ship-inert default gates
 * nothing, and a configured `include` turns `ask` for the covered tool so only
 * a composed answerer's `allowed-once` lets it through — uncovered tools
 * delegate without prompting a human.
 */

import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { SessionId } from '@deepseek-ai/dsh-session'
import ApprovalService, { type ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  mountAgentLoopTestDependencies,
  mountAgentLoopTestHarness,
  type AgentLoopTestHarness,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import * as approvalGate from '@deepseek-ai/dsh-approval-gate'

const GATED = 'mcp__ops__restart_service'
const NONGATED = 'mcp__ops__list_services'

/** Mount the production AgentLoop, the approval seam, and the gate with an optional config override. */
async function setup(overrides?: Parameters<typeof approvalGate.apply>[1]): Promise<{ ctx: Context; loop: AgentLoopTestHarness }> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  const loop = await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(ApprovalService)
  await ctx.plugin(approvalGate, overrides)
  return { ctx, loop }
}

let sessionSeq = 0

/** A production Agent whose session carries an open turn, so `approval.request` accepts the ask. */
async function agentOf(loop: AgentLoopTestHarness): Promise<Agent> {
  sessionSeq += 1
  const agent = await loop.create(SessionId(`approval-gate-s${sessionSeq}`))
  agent.session.append('turn/start', { turn: 1 })
  return agent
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
  loop: AgentLoopTestHarness,
  name: string,
  outcome: 'allow' | 'reject' | 'unavailable' | 'none',
): Promise<{ result: ToolExecutionResult; asked: boolean; reason: string | undefined }> {
  let asked = false
  let reason: string | undefined
  if (outcome !== 'none') {
    const answer: ApprovalOutcome = outcome === 'allow' ? 'allowed-once' : outcome === 'reject' ? 'rejected' : 'unavailable'
    ctx.on('approval/request', (request) => {
      asked = true
      reason = request.reason
      return Promise.resolve<ApprovalOutcome>(answer)
    })
  }
  const agent = await agentOf(loop)
  const batch = await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: ToolCallId('c1'), name, arguments: '{}' }],
    signal: new AbortController().signal,
    agent,
  })
  const [first] = batch.results
  if (first === undefined) throw new Error('tool result missing')
  return { result: first.result, asked, reason }
}

const GATE_ON_SERVICE = { include: [GATED], reason: 'restarting a service requires approval' }

describe('approval gate', () => {
  it('ships inert by default: an empty include gates nothing', async () => {
    const { ctx, loop } = await setup()
    const executed = { value: false }
    registerTool(ctx, GATED, executed)
    const { result, asked } = await run(ctx, loop, GATED, 'allow')
    expect(asked).toBe(false)
    expect(executed.value).toBe(true)
    expect(result.isError).toBe(false)
  })

  it('a configured include asks for the state-changing tool and allows once', async () => {
    const { ctx, loop } = await setup(GATE_ON_SERVICE)
    const executed = { value: false }
    registerTool(ctx, GATED, executed)
    const { result, asked } = await run(ctx, loop, GATED, 'allow')
    expect(asked).toBe(true)
    expect(executed.value).toBe(true)
    expect(result.isError).toBe(false)
  })

  it('a rejection denies the call before the tool runs', async () => {
    const { ctx, loop } = await setup(GATE_ON_SERVICE)
    const executed = { value: false }
    registerTool(ctx, GATED, executed)
    const { result, asked } = await run(ctx, loop, GATED, 'reject')
    expect(asked).toBe(true)
    expect(executed.value).toBe(false)
    expect(result.isError).toBe(true)
    expect(result.content).toEqual([{ type: 'text', text: 'Error: the user rejected tool "mcp__ops__restart_service"' }])
  })

  it('an unavailable approval channel fails closed (deny, tool never runs)', async () => {
    const { ctx, loop } = await setup(GATE_ON_SERVICE)
    const executed = { value: false }
    registerTool(ctx, GATED, executed)
    const { result, asked } = await run(ctx, loop, GATED, 'unavailable')
    expect(asked).toBe(true)
    expect(executed.value).toBe(false)
    expect(result.isError).toBe(true)
  })

  it('with no composed answerer the ask fails closed without a tool run', async () => {
    const { ctx, loop } = await setup(GATE_ON_SERVICE)
    const executed = { value: false }
    registerTool(ctx, GATED, executed)
    const { result, asked } = await run(ctx, loop, GATED, 'none')
    expect(asked).toBe(false)
    expect(executed.value).toBe(false)
    expect(result.isError).toBe(true)
  })

  it('an uncovered tool delegates without prompting a human', async () => {
    const { ctx, loop } = await setup(GATE_ON_SERVICE)
    const executed = { value: false }
    registerTool(ctx, NONGATED, executed)
    const { result, asked } = await run(ctx, loop, NONGATED, 'allow')
    expect(asked).toBe(false)
    expect(executed.value).toBe(true)
    expect(result.isError).toBe(false)
  })

  it('a custom include gates a different tool and leaves the default uncovered', async () => {
    const { ctx, loop } = await setup({ include: ['mcp__ops__reboot_host'], reason: 'reboot?', exclude: [] })
    const rebootExecuted = { value: false }
    const serviceExecuted = { value: false }
    registerTool(ctx, 'mcp__ops__reboot_host', rebootExecuted)
    registerTool(ctx, GATED, serviceExecuted)
    const gated = await run(ctx, loop, 'mcp__ops__reboot_host', 'allow')
    const open = await run(ctx, loop, GATED, 'allow')
    expect(gated.asked).toBe(true)
    expect(rebootExecuted.value).toBe(true)
    expect(open.asked).toBe(false)
    expect(serviceExecuted.value).toBe(true)
  })

  it('an exclude wins over include for the same tool name', async () => {
    const { ctx, loop } = await setup({ include: [GATED], exclude: [GATED] })
    const executed = { value: false }
    registerTool(ctx, GATED, executed)
    const { result, asked } = await run(ctx, loop, GATED, 'allow')
    expect(asked).toBe(false)
    expect(executed.value).toBe(true)
    expect(result.isError).toBe(false)
  })

  it('a rule supplies its own reason and gates the tools it names', async () => {
    const { ctx, loop } = await setup({ rules: [{ include: [GATED], reason: 'restart the service' }] })
    const executed = { value: false }
    registerTool(ctx, GATED, executed)
    const { result, asked, reason } = await run(ctx, loop, GATED, 'allow')
    expect(asked).toBe(true)
    expect(reason).toBe('restart the service')
    expect(executed.value).toBe(true)
    expect(result.isError).toBe(false)
  })

  it('a call covered only by the top-level include uses the top-level reason', async () => {
    const { ctx, loop } = await setup({
      include: [GATED],
      reason: 'default copy',
      rules: [{ include: ['mcp__ops__reboot_host'], reason: 'reboot copy' }],
    })
    const executed = { value: false }
    registerTool(ctx, GATED, executed)
    const { asked, reason } = await run(ctx, loop, GATED, 'allow')
    expect(asked).toBe(true)
    expect(reason).toBe('default copy')
  })

  it('the first matching rule wins when several cover the same call', async () => {
    const { ctx, loop } = await setup({
      rules: [
        { include: ['mcp__ops__*'], reason: 'broad rule' },
        { include: [GATED], reason: 'specific rule' },
      ],
    })
    const executed = { value: false }
    registerTool(ctx, GATED, executed)
    const { asked, reason } = await run(ctx, loop, GATED, 'allow')
    expect(asked).toBe(true)
    expect(reason).toBe('broad rule')
  })

  it('an exclude wins over a rule', async () => {
    const { ctx, loop } = await setup({ rules: [{ include: [GATED], reason: 'copy' }], exclude: [GATED] })
    const executed = { value: false }
    registerTool(ctx, GATED, executed)
    const { asked } = await run(ctx, loop, GATED, 'allow')
    expect(asked).toBe(false)
    expect(executed.value).toBe(true)
  })

  it('rejects a rule whose include is empty at load', async () => {
    await expect(setup({ rules: [{ include: [], reason: 'copy' }] }))
      .rejects.toThrow(/rules\[0\]\.include expected array length/)
  })
})
