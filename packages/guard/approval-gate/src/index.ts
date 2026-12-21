/**
 * Tool-call approval gate. For the tool names it is configured to cover, the
 * plugin returns an `ask` decision from the `tools/pre-execute` waterfall, so
 * the tool registry routes the call through the approval seam (`ctx.approval`)
 * and only proceeds on `allowed-once`; every other outcome denies the call
 * before anything executes. Uncovered tools delegate unchanged and never prompt
 * a human.
 *
 * The plugin ships inert: the default `include` is empty, so nothing is gated
 * until a deployment names the state-changing tools it wants behind approval.
 * Each pattern can carry its own reason through `rules`. The base composition
 * ships it this way.
 *
 * @module @deepseek-ai/dsh-approval-gate
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { PreToolDecision } from '@deepseek-ai/dsh-tools'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'approval-gate'

/** The default ``include``: empty, so the plugin ships inert and gates nothing until a deployment opts in. */
export const DEFAULT_INCLUDE: string[] = []

/** The model-visible reason shown on the approval prompt for a gated call, unless configured. */
export const DEFAULT_REASON =
  'This tool call is configured to require explicit approval before it runs.'

/**
 * One approval rule: the tool-name patterns it covers and the reason shown for
 * their calls. Rules give individual tools their own approval copy.
 */
export interface ApprovalRule {
  /** `*`-wildcard tool-name patterns this rule covers; at least one. */
  include: string[]
  /** Human-readable reason surfaced on the approval prompt for a call this rule covers. */
  reason: string
}

/** Configuration for the approval gate, validated by the same-named schemastery schema. */
export interface Config {
  /**
   * Tool-name patterns whose calls require approval; empty means no tool is
   * gated (the plugin is inert). Entries are `*`-wildcard predicates over tool
   * names at call time, not references to registry entries — a pattern matching
   * no registered tool is valid (the gate stays dormant until that tool mounts).
   */
  include?: string[]
  /** Tool-name patterns transparent to the gate (neither prompted nor blocked); wins over `include` and every rule. */
  exclude?: string[]
  /** Human-readable reason surfaced on the approval prompt for a covered call no rule matches. */
  reason?: string
  /**
   * Per-pattern reasons that also cover the patterns they name. The first rule
   * whose `include` matches a call supplies its reason; a call covered only by
   * the top-level `include` uses `reason`.
   */
  rules?: ApprovalRule[]
}

export const Config: z<Config> = z.object({
  include: z.array(z.string()).default(DEFAULT_INCLUDE),
  exclude: z.array(z.string()).default([]),
  reason: z.string().default(DEFAULT_REASON),
  rules: z.array(z.object({
    include: z.array(z.string()).min(1),
    reason: z.string(),
  })).default([]),
})

/** Compile one `*`-wildcard pattern to an anchored RegExp (every other regex metacharacter is matched literally). */
function wildcardToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[|\\{}()[\]^$+?.]/g, String.raw`\$&`)
  return new RegExp(`^${escaped.replaceAll('*', '.*')}$`)
}

/**
 * Install the approval gate.
 * @param ctx - plugin context; the listener is scoped to it and disposed with it.
 * @param config - validated {@link Config}; every pattern list is compiled once here.
 */
export function apply(ctx: Context, config: Config): void {
  const includePatterns = (config.include as string[]).map(wildcardToRegExp)
  const excludePatterns = (config.exclude as string[]).map(wildcardToRegExp)
  const rules = (config.rules as ApprovalRule[]).map(rule => ({
    patterns: rule.include.map(wildcardToRegExp),
    reason: rule.reason,
  }))
  const defaultReason = config.reason as string

  /** Whether one compiled pattern list covers a tool name. */
  function matchesAny(patterns: readonly RegExp[], toolName: string): boolean {
    return patterns.some(pattern => pattern.test(toolName))
  }

  /** The reason for one covered call: the first matching rule, else the configured default. */
  function reasonFor(toolName: string): string {
    return rules.find(rule => matchesAny(rule.patterns, toolName))?.reason ?? defaultReason
  }

  /** Whether one tool call is covered by the gate (exclude wins over include and every rule). */
  function gated(toolName: string): boolean {
    if (matchesAny(excludePatterns, toolName)) return false
    return matchesAny(includePatterns, toolName) || rules.some(rule => matchesAny(rule.patterns, toolName))
  }

  ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    // Uncovered tools delegate unchanged; a later listener (or the registry's
    // allow default) decides, and no human is prompted.
    if (!gated(exec.name)) return next()
    return { kind: 'ask', reason: reasonFor(exec.name) }
  })
}
