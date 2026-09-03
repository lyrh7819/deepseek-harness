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
 * The base composition ships it this way; the web profile opts it in for the
 * netops interface-description setter.
 *
 * @module @deepseek-ai/dsh-tool-approval
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { PreToolDecision } from '@deepseek-ai/dsh-tools'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'tool-approval'

/** The default ``include``: empty, so the plugin ships inert and gates nothing until a deployment opts in. */
export const DEFAULT_INCLUDE: string[] = []

/** The model-visible reason shown on the approval prompt for a gated call, unless configured. */
export const DEFAULT_REASON =
  'This tool call is configured to require explicit approval before it runs.'

/** Configuration for the approval gate, validated by the same-named schemastery schema. */
export interface Config {
  /**
   * Tool-name patterns whose calls require approval; empty means no tool is
   * gated (the plugin is inert). Entries are `*`-wildcard predicates over tool
   * names at call time, not references to registry entries — a pattern matching
   * no registered tool is valid (the gate stays dormant until that tool mounts).
   */
  include?: string[]
  /** Tool-name patterns transparent to the gate (neither prompted nor blocked). */
  exclude?: string[]
  /** Human-readable reason surfaced on the approval prompt for a gated call. */
  reason?: string
}

export const Config: z<Config> = z.object({
  include: z.array(z.string()).default(DEFAULT_INCLUDE),
  exclude: z.array(z.string()).default([]),
  reason: z.string().default(DEFAULT_REASON),
})

/** Compile one `*`-wildcard pattern to an anchored RegExp (every other regex metacharacter is matched literally). */
function wildcardToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[|\\{}()[\]^$+?.]/g, String.raw`\$&`)
  return new RegExp(`^${escaped.replaceAll('*', '.*')}$`)
}

/**
 * Install the approval gate.
 * @param ctx - plugin context; the listener is scoped to it and disposed with it.
 * @param config - validated {@link Config}; `include`/`exclude` are compiled once here.
 */
export function apply(ctx: Context, config: Config): void {
  const includePatterns = (config.include as string[]).map(wildcardToRegExp)
  const excludePatterns = (config.exclude as string[]).map(wildcardToRegExp)
  const reason = config.reason as string

  /** Whether one tool call is covered by the gate (exclude wins over include). */
  function gated(toolName: string): boolean {
    if (excludePatterns.some(pattern => pattern.test(toolName))) return false
    return includePatterns.some(pattern => pattern.test(toolName))
  }

  ctx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
    // Uncovered tools delegate unchanged; a later listener (or the registry's
    // allow default) decides, and no human is prompted.
    if (!gated(exec.name)) return next()
    return { kind: 'ask', reason }
  })
}
