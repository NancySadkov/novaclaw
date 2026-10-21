import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"


type ClaimStatus = "spec" | "ported" | "dropped"

const CLAIMS: readonly string[] = [
  "auto-titles a reasoning model through the shared token-budget controller",
  "advertises and executes a globally attached application tool",
  "starts a real runner turn after default prompt recording",
  "streams one request with registry definitions from chronological V2 user history",
  "retries the first provider turn after system context becomes available",
  "interrupts a source Location runner after a Session moves",
  "fails gracefully when a stored context snapshot cannot be decoded",
  "reuses one durable baseline after the context producer changes",
  "includes the effective default agent system before durable context",
  "uses the configured default agent system for omitted-agent sessions",
  "uses an explicitly selected non-build agent system",
  "updates selected-agent skill guidance after an agent switch",
  "keeps the sampled agent when selection changes during observation",
  "keeps the sampled model when selection changes during model resolution",
  "admits removed context as a chronological System message",
  "keeps the baseline and chronological System updates after a model switch",
  "preserves the baseline while context is temporarily unavailable",
  "rebuilds the baseline directly after completed compaction",
  "automatically compacts into a completed summary and retained recent turn",
  "manual compact runs a compact-only cycle with reason manual and drains no turn",
  "forces one compaction and retries after provider context overflow",
  "persists a second context overflow after one recovery",
  "recovers once from a raw context overflow failure",
  "publishes the original overflow when recovery summarization fails",
  "interrupts overflow recovery while the summary provider is running",
  "preserves effective System updates while compaction rebaseline is blocked",
  "projects reasoning and tool events without executing or continuing tools",
  "continues with reloaded history after durably settling one local tool call",
  "reloads a model switch before a tool-driven continuation turn",
  "restores durable reasoning provider metadata in a second-turn request",
  "replays durable provider-executed tool results inline in a second-turn request",
  "starts recorded local tools eagerly and awaits settlement before continuing",
  "settles repeated provider-local tool call IDs against their owning assistant messages",
  "joins concurrent resume calls into one active provider run",
  "steers an active provider turn with newly recorded prompts",
  "promotes queued input at the next settled reasoning or tool boundary",
  "preserves durable queued input for a later wake after interruption",
  "preserves durable steering input for a later resume after interruption",
  "promotes queued inputs one at a time in FIFO order",
  "promotes queued input after steering continuation ends",
  "coalesces steers at the next queued user boundary without delaying the user",
  "coalesces multiple active steering prompts into one continuation turn",
  "runs steering input accepted while the active provider turn fails",
  "durably fails local tools left running by a prior process before continuing",
  "durably fails hosted tools left running by a prior process before continuing inline",
  "durably fails pending tool input left by a prior process before continuing",
  "promotes the first queued input when woken while idle",
  "retries inbox input after prompt projection rolls back",
  "does not strand a committed promotion when a post-commit listener defects",
  "runs different sessions concurrently",
  "bounds 64-character session prompt cache keys",
  "fans out one failed run and allows a later retry",
  "durably settles local tool failures before continuing",
  "returns unexpected local tool defects to the model and continues",
  "interrupts runner continuation when a question is dismissed",
  "awaits started local tools before surfacing provider stream failure",
  "durably fails blocked local tools when a provider turn is interrupted",
  "interrupts a blocked provider turn without local tool execution",
  "durably fails blocked local tools when interrupted while awaiting settlement",
  "forces a text response on an agent's configured final step",
  "resets the configured step allowance when steering input promotes",
  "projects provider errors as terminal assistant step failures",
  "projects provider errors emitted before assistant step start",
  "does not recover context overflow after durable assistant output",
  "projects raw provider stream failures as terminal assistant step failures",
  "accepts a malformed stream tail as broken context and continues without replaying the request",
  "does not continue automatically after a provider error follows a local tool call",
  "durably fails a hosted tool when its provider errors before returning a result",
  "durably fails a hosted tool left unresolved at normal provider EOF",
  "durably fails a hosted tool left unresolved by a raw provider stream failure",
  "keeps interleaved assistant text blocks separate",
  "broadcasts provider ${kind} deltas without storing projection rewrites",
  "durably closes partial ${kind} when the provider stream fails",
  "durably closes partial ${kind} when the provider stream is interrupted",
  "rejects duplicate streamed text starts",
  "transitions streamed raw tool input to parsed called input",
  "rejects malformed streamed tool input ordering",
]

const OLD_SUITE = "session-runner.test.ts"

function declaredTitles(): string[] {
  const file = path.join(import.meta.dir, OLD_SUITE)
  if (!fs.existsSync(file)) return []
  const source = fs.readFileSync(file, "utf8")
  const titles: string[] = []
  for (const match of source.matchAll(PATTERN)) titles.push(match[2]!)
  return titles
}

const PATTERN = /it\.(?:effect|live)\(\s*(["'`])([\s\S]*?)\1/g

const STATUS: Readonly<Record<string, { status: Exclude<ClaimStatus, "spec">; where: string }>> = {
  "streams one request with registry definitions from chronological V2 user history": {
    status: "ported",
    where: "session-runner-turn.test.ts",
  },
  "includes the effective default agent system before durable context": {
    status: "ported",
    where: "session-runner-agent.test.ts",
  },
  "uses the configured default agent system for omitted-agent sessions": {
    status: "ported",
    where: "session-runner-agent.test.ts",
  },
  "uses an explicitly selected non-build agent system": {
    status: "ported",
    where: "session-runner-agent.test.ts",
  },
  "rejects duplicate streamed text starts": {
    status: "ported",
    where: "session-runner-projection.test.ts",
  },
  "rejects malformed streamed tool input ordering": {
    status: "ported",
    where: "session-runner-projection.test.ts",
  },
  "keeps interleaved assistant text blocks separate": {
    status: "ported",
    where: "session-runner-projection.test.ts",
  },
  "transitions streamed raw tool input to parsed called input": {
    status: "ported",
    where: "session-runner-projection.test.ts",
  },
  "projects provider errors as terminal assistant step failures": {
    status: "ported",
    where: "session-runner-errors.test.ts",
  },
  "projects provider errors emitted before assistant step start": {
    status: "ported",
    where: "session-runner-errors.test.ts",
  },
  "bounds 64-character session prompt cache keys": {
    status: "ported",
    where: "session-runner-turn.test.ts",
  },
  "admits removed context as a chronological System message": {
    status: "ported",
    where: "session-runner-context.test.ts",
  },
  "preserves the baseline while context is temporarily unavailable": {
    status: "ported",
    where: "session-runner-context.test.ts",
  },
  "reuses one durable baseline after the context producer changes": {
    status: "ported",
    where: "session-runner-context.test.ts",
  },
  "retries the first provider turn after system context becomes available": {
    status: "ported",
    where: "session-runner-context.test.ts",
  },
  "starts a real runner turn after default prompt recording": {
    status: "ported",
    where: "session-runner-context.test.ts",
  },
  "advertises and executes a globally attached application tool": {
    status: "ported",
    where: "session-runner-tools.test.ts",
  },
  "starts recorded local tools eagerly and awaits settlement before continuing": {
    status: "ported",
    where: "session-runner-tools.test.ts",
  },
  "keeps the sampled model when selection changes during model resolution": {
    status: "ported",
    where: "session-runner-agent.test.ts",
  },
  "steers an active provider turn with newly recorded prompts": {
    status: "ported",
    where: "session-runner-steering.test.ts",
  },
  "joins concurrent resume calls into one active provider run": {
    status: "ported",
    where: "session-runner-steering.test.ts",
  },
  "coalesces multiple active steering prompts into one continuation turn": {
    status: "ported",
    where: "session-runner-steering.test.ts",
  },
  "promotes queued inputs one at a time in FIFO order": {
    status: "ported",
    where: "session-runner-steering.test.ts",
  },
  "coalesces steers at the next queued user boundary without delaying the user": {
    status: "ported",
    where: "session-runner-steering.test.ts",
  },
  "promotes queued input at the next settled reasoning or tool boundary": {
    status: "ported",
    where: "session-runner-steering.test.ts",
  },
  "promotes the first queued input when woken while idle": {
    status: "ported",
    where: "session-runner-steering.test.ts",
  },
  "preserves durable queued input for a later wake after interruption": {
    status: "ported",
    where: "session-runner-steering.test.ts",
  },
  "preserves durable steering input for a later resume after interruption": {
    status: "ported",
    where: "session-runner-steering.test.ts",
  },
  "promotes queued input after steering continuation ends": {
    status: "ported",
    where: "session-runner-steering.test.ts",
  },
  "runs different sessions concurrently": {
    status: "ported",
    where: "session-runner-steering.test.ts",
  },
  "broadcasts provider ${kind} deltas without storing projection rewrites": {
    status: "ported",
    where: "session-runner-fragments.test.ts",
  },
  "durably closes partial ${kind} when the provider stream fails": {
    status: "ported",
    where: "session-runner-fragments.test.ts",
  },
  "durably closes partial ${kind} when the provider stream is interrupted": {
    status: "ported",
    where: "session-runner-fragments.test.ts",
  },
  "continues with reloaded history after durably settling one local tool call": {
    status: "ported",
    where: "session-runner-tools.test.ts",
  },
  "durably settles local tool failures before continuing": {
    status: "ported",
    where: "session-runner-tools.test.ts",
  },
  "returns unexpected local tool defects to the model and continues": {
    status: "ported",
    where: "session-runner-tools.test.ts",
  },
  "durably fails a hosted tool when its provider errors before returning a result": {
    status: "ported",
    where: "session-runner-hosted-tools.test.ts",
  },
  "durably fails a hosted tool left unresolved at normal provider EOF": {
    status: "ported",
    where: "session-runner-hosted-tools.test.ts",
  },
  "durably fails a hosted tool left unresolved by a raw provider stream failure": {
    status: "ported",
    where: "session-runner-hosted-tools.test.ts",
  },
  "durably fails local tools left running by a prior process before continuing": {
    status: "ported",
    where: "session-runner-recovery.test.ts",
  },
  "durably fails hosted tools left running by a prior process before continuing inline": {
    status: "ported",
    where: "session-runner-recovery.test.ts",
  },
  "durably fails pending tool input left by a prior process before continuing": {
    status: "ported",
    where: "session-runner-recovery.test.ts",
  },
  "awaits started local tools before surfacing provider stream failure": {
    status: "ported",
    where: "session-runner-blocked-tools.test.ts",
  },
  "durably fails blocked local tools when a provider turn is interrupted": {
    status: "ported",
    where: "session-runner-blocked-tools.test.ts",
  },
  "restores durable reasoning provider metadata in a second-turn request": {
    status: "ported",
    where: "session-runner-reasoning.test.ts",
  },
  "replays durable provider-executed tool results inline in a second-turn request": {
    status: "ported",
    where: "session-runner-hosted-tools.test.ts",
  },
  "does not continue automatically after a provider error follows a local tool call": {
    status: "ported",
    where: "session-runner-blocked-tools.test.ts",
  },
  "interrupts a blocked provider turn without local tool execution": {
    status: "ported",
    where: "session-runner-blocked-tools.test.ts",
  },
  "durably fails blocked local tools when interrupted while awaiting settlement": {
    status: "ported",
    where: "session-runner-blocked-tools.test.ts",
  },
  "manual compact runs a compact-only cycle with reason manual and drains no turn": {
    status: "ported",
    where: "session-runner-compaction.test.ts",
  },
  "automatically compacts into a completed summary and retained recent turn": {
    status: "ported",
    where: "session-runner-compaction.test.ts",
  },
  "forces one compaction and retries after provider context overflow": {
    status: "ported",
    where: "session-runner-compaction.test.ts",
  },
  "persists a second context overflow after one recovery": {
    status: "ported",
    where: "session-runner-compaction.test.ts",
  },
  "recovers once from a raw context overflow failure": {
    status: "ported",
    where: "session-runner-compaction.test.ts",
  },
  "publishes the original overflow when recovery summarization fails": {
    status: "ported",
    where: "session-runner-compaction.test.ts",
  },
  "does not recover context overflow after durable assistant output": {
    status: "ported",
    where: "session-runner-errors.test.ts",
  },
  "accepts a malformed stream tail as broken context and continues without replaying the request": {
    status: "ported",
    where: "session-runner-errors.test.ts",
  },
  "projects raw provider stream failures as terminal assistant step failures": {
    status: "ported",
    where: "session-runner-errors.test.ts",
  },
  "forces a text response on an agent's configured final step": {
    status: "ported",
    where: "session-runner-steps.test.ts",
  },
  "resets the configured step allowance when steering input promotes": {
    status: "ported",
    where: "session-runner-steps.test.ts",
  },
  "fans out one failed run and allows a later retry": {
    status: "ported",
    where: "session-runner-steering.test.ts",
  },
  "runs steering input accepted while the active provider turn fails": {
    status: "ported",
    where: "session-runner-steering.test.ts",
  },
  "auto-titles a reasoning model through the shared token-budget controller": {
    status: "dropped",
    where:
      "the feature itself is RETIRED — owner, 2026-10-15: session titles were replaced by named explicit agents. The auto-titler, its call sites and `session-runner-title.test.ts` are deleted rather than kept passing on dead code.",
  },
  "projects reasoning and tool events without executing or continuing tools": {
    status: "ported",
    where: "session-runner-projection.test.ts",
  },
  "settles repeated provider-local tool call IDs against their owning assistant messages": {
    status: "ported",
    where: "session-runner-tools.test.ts",
  },
  "fails gracefully when a stored context snapshot cannot be decoded": {
    status: "ported",
    where: "session-runner-context.test.ts",
  },
  "keeps the sampled agent when selection changes during observation": {
    status: "ported",
    where: "session-runner-agent.test.ts",
  },
  "updates selected-agent skill guidance after an agent switch": {
    status: "ported",
    where: "session-runner-agent.test.ts",
  },
  "keeps the baseline and chronological System updates after a model switch": {
    status: "ported",
    where: "session-runner-context.test.ts",
  },
  "rebuilds the baseline directly after completed compaction": {
    status: "ported",
    where: "session-runner-context.test.ts",
  },
  "reloads a model switch before a tool-driven continuation turn": {
    status: "ported",
    where: "session-runner-agent.test.ts",
  },
  "interrupts overflow recovery while the summary provider is running": {
    status: "ported",
    where: "session-runner-compaction.test.ts",
  },
  "preserves effective System updates while compaction rebaseline is blocked": {
    status: "ported",
    where: "session-runner-context.test.ts",
  },
  "retries inbox input after prompt projection rolls back": {
    status: "ported",
    where: "session-runner-promotion.test.ts",
  },
  "does not strand a committed promotion when a post-commit listener defects": {
    status: "ported",
    where: "session-runner-promotion.test.ts",
  },
  "interrupts runner continuation when a question is dismissed": {
    status: "ported",
    where: "session-runner-blocked-tools.test.ts",
  },
  "interrupts a source Location runner after a Session moves": {
    status: "ported",
    where: "session-runner-move.test.ts",
  },
}

describe("the session-runner claims ledger", () => {
  test("the ledger lists exactly what the suite declares, minus what has left it", () => {
    const declared = declaredTitles()
    const expected = CLAIMS.filter((claim) => STATUS[claim] === undefined)
    expect(declared.length, "the suite's declaration count moved — reconcile the ledger").toBe(expected.length)
    expect([...declared].sort(), "a test was added, renamed or removed without a ledger entry").toEqual(
      [...expected].sort(),
    )
  })

  test("🔴 a ported claim is GONE from the old suite, not duplicated in it", () => {
    const declared = new Set(declaredTitles())
    for (const [claim, entry] of Object.entries(STATUS)) {
      expect(declared.has(claim), `"${claim}" is marked ${entry.status} but still declared in the old suite`).toBe(
        false,
      )
    }
  })

  test("every ported claim names where it went, and that file exists", () => {
    for (const [claim, entry] of Object.entries(STATUS)) {
      if (entry.status !== "ported") continue
      expect(entry.where, `"${claim}" is ported but names no replacement file`).toBeTruthy()
      expect(
        fs.existsSync(path.join(import.meta.dir, entry.where)),
        `"${claim}" names ${entry.where}, which does not exist`,
      ).toBe(true)
    }
  })

  test("the remaining claims are the size of the job left", () => {
    const remaining = CLAIMS.filter((claim) => STATUS[claim] === undefined)
    expect(remaining.length).toBe(CLAIMS.length - Object.keys(STATUS).length)
    expect(remaining.length).toBe(0)
  })

  test("🔴 the old suite is DELETED, and cannot come back", () => {
    expect(
      fs.existsSync(path.join(import.meta.dir, OLD_SUITE)),
      `${OLD_SUITE} was deleted when its last claim was ported — it must not return`,
    ).toBe(false)
  })

  test("the remaining declarations are 0 tests, and the ledger knows why", () => {
    const remaining = CLAIMS.filter((claim) => STATUS[claim] === undefined)
    const parameterised = remaining.filter((claim) => claim.includes("${kind}"))
    expect(parameterised.length).toBe(0)
    const FRAGMENT_KINDS = 3
    expect(remaining.length - parameterised.length + parameterised.length * FRAGMENT_KINDS).toBe(0)
  })
})
