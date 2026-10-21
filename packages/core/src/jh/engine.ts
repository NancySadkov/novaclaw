export * as JhEngine from "./engine"


import { Effect, Exit } from "effect"
import type { Presence } from "../presence"
import { Hash } from "../util/hash"
import { displayPath } from "../util/path"
import { Token } from "../util/token"
import { JhTree } from "./tree"
import { JhController } from "./controller"
import { JhStep } from "./step"
import { JhDataflow } from "./dataflow"
import { JhContext } from "./context"
import { JhBudget } from "./budget"
import { JhVerifier } from "./verifier"
import { JhExpander } from "./expander"
import { JhStaleness } from "./staleness"
import { JhRegression } from "./regression"
import { JhLadder } from "./ladder"
import { JhLog } from "./log"
import type { JhBasicTools } from "./tools-basic"
import type { JhProcessRunner } from "./process-runner"
import type { JhArtifact } from "./artifact"

export interface LLMFail {
  readonly message: string
}

export interface Deps {
  readonly introspect: (p: JhExpander.PromptPair) => Effect.Effect<string, LLMFail>
  readonly think?: (p: JhExpander.PromptPair) => Effect.Effect<string, LLMFail>
  readonly thinkOn?: ReadonlyArray<"decompose" | "recover" | "atomic">
  readonly executor: JhBasicTools.Executor
  readonly runner: JhProcessRunner.Runner
  readonly artifacts: JhArtifact.Store
  readonly fileExists: (relPath: string, cwd: string) => boolean
  readonly filePresence?: (relPath: string, cwd: string) => Presence.Answer
  readonly cwd: string
  readonly toolNames: ReadonlyArray<string>
  readonly environment?: string
  readonly forceRootDecompose?: boolean
  readonly listFiles?: () => ReadonlyArray<{ readonly name: string; readonly content: string }>
  readonly verifyGoal?: boolean
  readonly staleness?: boolean
  readonly goalCheckCache?: boolean
  readonly evidence?: boolean
  readonly taskComplete?: (input: { readonly workspace: string; readonly lastOutput: string }) => {
    readonly done: boolean
    readonly detail: string
    readonly score?: number
  }
  readonly completionGate?: () => Effect.Effect<{ readonly ok: boolean; readonly detail: string }>
  readonly completionGateChecks?: number
  readonly keepBest?: boolean
  readonly ladder?: boolean
  readonly forcedAnalyze?: boolean
  readonly autoRevert?: boolean
  readonly revertWorkspace?: () => Effect.Effect<{ readonly ok: boolean; readonly detail: string }>
  readonly lazyPlan?: boolean
  readonly targetedRebuild?: boolean
  readonly regressionGate?: boolean
  readonly maxSuiteMs?: number
  readonly now?: () => number
  readonly phaseGate?: boolean
  readonly rederive?: boolean
  readonly numberedWorkspace?: boolean
  readonly fullFiles?: boolean
  readonly txEdits?: boolean
  readonly noForceSplit?: boolean
  readonly budget?: { readonly startedAt: number; readonly wallMs: number; readonly now: () => number }
  readonly budgetAware?: boolean
  readonly suspectTests?: boolean
  readonly numericsHint?: string
  readonly numericsHintFor?: (info: { readonly bestScore: number }) => string
  readonly restoreOnDrop?: boolean
  readonly coordMode?: boolean
  readonly checkTimeoutMs?: number
  readonly oracleHint?: boolean
  readonly neverGreen?: boolean
  readonly aborted?: () => boolean
  readonly limits: {
    readonly maxDepth: number
    readonly maxTotalSteps: number
    readonly contextTokens?: number
  }
  readonly trigger: JhBudget.SplitTrigger
  readonly onLog?: (entry: JhLog.Sequenced) => void
  readonly checkpoint?: (state: State) => Effect.Effect<void>
}

export interface State {
  readonly controller: JhController.State
  readonly tree: JhTree.Tree
  readonly artifacts: ReadonlyArray<JhArtifact.Stored>
  readonly log: ReadonlyArray<JhLog.Sequenced>
  readonly telemetry: ReadonlyMap<string, JhBudget.Telemetry>
}

export interface Report {
  readonly status: "done" | "blocked"
  readonly reason?: string
  readonly state: State
  readonly keptBest: boolean
}

const stripSubsteps = (d: JhStep.StepDraft): Omit<JhStep.StepDraft, "substeps"> => {
  const { substeps, ...rest } = d
  return rest
}

const flattenTopLevel = (
  drafts: ReadonlyArray<JhStep.StepDraft>,
): { readonly drafts: ReadonlyArray<JhStep.StepDraft>; readonly discarded: number } => {
  const countNested = (d: JhStep.StepDraft): number => (d.substeps ?? []).reduce((n, c) => n + 1 + countNested(c), 0)
  let discarded = 0
  const flat = drafts.map((d) => {
    if (d.substeps && d.substeps.length > 0) {
      discarded += countNested(d)
      return { ...d, substeps: undefined }
    }
    return d
  })
  return { drafts: flat, discarded }
}

const EXPLORE_CAP = 15
const STUCK_REPEATS = 3
const SOFT_DECOMPOSE_ATTEMPTS = 3
const AUTO_REVERT_AFTER = 3
const MAX_SUITE_MS = 60_000
const REGRESSION_TAIL = 1500
const REDERIVE_AFTER = 4
const GATE_YIELD_AFTER = 3
const SUSPECT_AFTER = 4
const NUMERIC_SCORE_FLOOR = 0.05
const NUMERIC_PLATEAU = 3
const DROP_RESTORE_AFTER = 2
const RESTORE_FLOOR = 0.1
const COORD_AFTER = 3
const NEAR_DONE = 0.999
const NEVERGREEN_AFTER = 3
const COORD_CUMULATIVE = 6
export const COMPLETION_GATE_MAX_CHECKS = 2
const FILE_RENDER_CAP = 24_000
const WAVE4_FILE_CAP = 8_000
const MIN_FILE_CAP = 500
const WORKSPACE_SEP = "\n\n"
const OMISSION_NOTICE_RESERVE = 240
export const WORKSPACE_CONTEXT_SHARE = 0.5
export const DEFAULT_CONTEXT_TOKENS = 32_768
export const workspaceCharBudget = (contextTokens: number | undefined): number =>
  Token.charsFromTokens(
    Math.floor(
      (contextTokens !== undefined && Number.isFinite(contextTokens) && contextTokens > 0
        ? contextTokens
        : DEFAULT_CONTEXT_TOKENS) * WORKSPACE_CONTEXT_SHARE,
    ),
  )

export function renderFiles(
  files: ReadonlyArray<{ readonly name: string; readonly content: string }>,
  opts: { readonly numbered: boolean; readonly fullFiles: boolean },
  budgetChars: number,
): string {
  if (files.length === 0) return ""
  const bodies = files.map((f) => renderFileBlock(f.name, f.content, opts))
  const sizeOf = (n: number): number => {
    let total = Math.max(0, n - 1) * WORKSPACE_SEP.length
    for (let i = 0; i < n; i++) total += bodies[i]!.length
    return total
  }
  if (sizeOf(bodies.length) <= budgetChars) return bodies.join(WORKSPACE_SEP)
  const budget = Math.max(MIN_FILE_CAP, budgetChars - OMISSION_NOTICE_RESERVE)
  let keep = bodies.length
  while (keep > 1 && sizeOf(keep) > budget) keep--
  const kept = bodies.slice(0, keep)
  if (keep === 1 && kept[0]!.length > budget) {
    let cap = budget
    kept[0] = renderFileBlock(files[0]!.name, files[0]!.content, { ...opts, cap })
    for (let i = 0; i < 8 && kept[0]!.length > budget && cap > MIN_FILE_CAP; i++) {
      cap = Math.max(MIN_FILE_CAP, Math.floor((cap * budget) / kept[0]!.length))
      kept[0] = renderFileBlock(files[0]!.name, files[0]!.content, { ...opts, cap })
    }
  }
  const dropped = bodies.length - keep
  if (dropped === 0) return kept.join(WORKSPACE_SEP)
  return [
    ...kept,
    `### (${dropped} least-recently-modified file block(s) omitted — the working directory does not fit this model's context; use read_file "<name>" to see one)`,
  ].join(WORKSPACE_SEP)
}

function renderFileBlock(
  name: string,
  content: string,
  opts: { readonly numbered: boolean; readonly fullFiles: boolean; readonly cap?: number },
): string {
  const flagCap = opts.fullFiles ? FILE_RENDER_CAP : WAVE4_FILE_CAP
  const cap = opts.cap === undefined ? flagCap : Math.max(MIN_FILE_CAP, Math.min(opts.cap, flagCap))
  const numberize = (text: string): string =>
    opts.numbered
      ? text
          .split("\n")
          .map((l, i) => `${i + 1}→${l}`)
          .join("\n")
      : text
  let body: string
  if (!opts.fullFiles) {
    body = numberize(content.length > cap ? content.slice(0, cap) + "\n…[truncated]…" : content)
  } else if (content.length <= cap) {
    body = numberize(content)
  } else {
    const lines = content.split("\n")
    const headBudget = Math.floor(cap * 0.6)
    const tailBudget = cap - headBudget
    let hc = 0
    let headEnd = 0
    while (headEnd < lines.length && hc + lines[headEnd]!.length + 1 <= headBudget) {
      hc += lines[headEnd]!.length + 1
      headEnd++
    }
    let tc = 0
    let tailStart = lines.length
    while (tailStart > headEnd + 1 && tc + lines[tailStart - 1]!.length + 1 <= tailBudget) {
      tc += lines[tailStart - 1]!.length + 1
      tailStart--
    }
    const num = (text: string, idx: number): string => (opts.numbered ? `${idx + 1}→${text}` : text)
    const head = lines.slice(0, headEnd).map((l, i) => num(l, i))
    const tail = lines.slice(tailStart).map((l, i) => num(l, tailStart + i))
    const elision = `…lines ${headEnd + 1}-${tailStart} omitted (${tailStart - headEnd} lines; use read_file "${name}" to see them)…`
    body = [...head, elision, ...tail].join("\n")
  }
  return `### ${name}\n\`\`\`\n${body}\n\`\`\``
}
const ROOT_INTROSPECT_ATTEMPTS = 10
const errorSig = (detail: string): string => detail.slice(0, 160).trim()
const checkRank = (c: JhStep.Check): number =>
  c.type === "output_equals" ? 4 : c.type === "run" ? 3 : c.type === "compile" ? 2 : c.type === "file_exists" ? 1 : 0
const ESCALATE_AFTER = 4
const fixNodeGoal = (baseGoal: string, detail: string, priorAttempts: number): string =>
  priorAttempts >= ESCALATE_AFTER
    ? `Several attempts at "${baseGoal}" have FAILED with the SAME wrong result — ${detail}. STOP tweaking the current code: REWRITE the computation from scratch with a cleaner, DIFFERENT approach, re-derive the math carefully step by step, and ADD printf statements to print each intermediate value so you can see EXACTLY where it diverges from what you expect — then recompile and re-run.`
    : `The previous attempt at "${baseGoal}" did not pass its check — ${detail}. Do the next single action to fix it: if the program's OUTPUT is WRONG or it crashed, EDIT the source code to fix the bug, RECOMPILE, then re-run and verify — do NOT just re-run the same binary.`
const stageFixGoal = (
  stage: JhLadder.Stage,
  baseGoal: string,
  detail: string,
  instrument = true,
): { readonly goal: string; readonly analyze: boolean } => {
  if (!instrument) {
    switch (stage) {
      case "analyze":
        return {
          goal: `The attempts at "${baseGoal}" keep failing — ${detail}. Do NOT redo the whole thing yet. First DIAGNOSE: name precisely which part of your work the check is rejecting and WHY, quoting the exact offending element, before you change anything.`,
          analyze: false,
        }
      case "targeted_fix":
        return {
          goal: `Using that diagnosis, change ONLY the specific part the check rejected — leave everything else exactly as it is — then re-verify.`,
          analyze: false,
        }
      case "rewrite":
        return {
          goal: `Several attempts at "${baseGoal}" have FAILED the same way — ${detail}. Stop patching: redo THIS piece from scratch with a genuinely DIFFERENT approach that avoids the repeated failure, then re-verify.`,
          analyze: false,
        }
      default: // tweak
        return {
          goal: `The previous attempt at "${baseGoal}" did not pass its check — ${detail}. Make the smallest change that addresses exactly what the check reported, then re-verify.`,
          analyze: false,
        }
    }
  }
  switch (stage) {
    case "analyze":
      return {
        goal: `The attempts at "${baseGoal}" keep failing — ${detail}. Do NOT rewrite yet. INSTRUMENT the program: add labeled debug prints so each key intermediate quantity prints on its OWN line as NAME=value (at least 3 distinct values on the code path that produces the wrong result), recompile, and run. The OUTPUT of this step is those diagnostic NAME=value lines.`,
        analyze: true,
      }
    case "targeted_fix":
      return {
        goal: `Diagnostic NAME=value output from the last run is shown in the context above. State which SINGLE function or computation the printed values prove to be wrong, and fix ONLY that — do not rewrite anything else. Then recompile and re-run.`,
        analyze: false,
      }
    case "rewrite":
      return {
        goal: `Several attempts at "${baseGoal}" have FAILED with the SAME wrong result — ${detail}. STOP tweaking the current code: REWRITE the computation from scratch with a cleaner, DIFFERENT approach, re-derive the math step by step, and ADD printf statements to print each intermediate value — then recompile and re-run.`,
        analyze: false,
      }
    default: // tweak
      return {
        goal: `The previous attempt at "${baseGoal}" did not pass its check — ${detail}. Do the next single action to fix it: if the program's OUTPUT is WRONG or it crashed, EDIT the source to fix the bug, RECOMPILE, then re-run and verify — do NOT just re-run the same binary.`,
        analyze: false,
      }
  }
}
const isOpaqueCrash = (detail: string): boolean => {
  const d = detail.trim()
  return d === "" || d.includes("runtime CRASH")
}
const NAME_VALUE = /^\s*[A-Za-z_][\w.[\]]* *= *-?[\d.]/gm
const hasInstrumentation = (output: string): boolean => (output.match(NAME_VALUE) ?? []).length >= 3

export function runTask(deps: Deps, task: { readonly goal: string }, resume?: State): Effect.Effect<Report> {
  const { maxDepth, maxTotalSteps } = deps.limits
  const workspaceBudget = workspaceCharBudget(deps.limits.contextTokens)

  const controller = resume ? JhController.clone(resume.controller) : JhController.create()
  const elapsedBefore = controller.elapsedMs
  const elapsed = () => elapsedBefore + (deps.budget ? Math.max(0, deps.budget.now() - deps.budget.startedAt) : 0)

  let tree: JhTree.Tree =
    resume?.tree ?? JhTree.create({ goal: task.goal, size: "atomic", success: "the task is complete" })
  const telemetry = new Map<string, JhBudget.Telemetry>(resume?.telemetry ?? [])
  const logArr: JhLog.Sequenced[] = [...(resume?.log ?? [])]
  let seq = logArr.length

  const staleness = deps.staleness !== false && deps.listFiles ? JhStaleness.tracker(controller.staleness) : undefined
  const snapFiles = (): ReadonlyArray<JhStaleness.FileSnap> => (staleness ? staleness.snap(deps.listFiles!()) : [])
  const baseName = (s: string): string =>
    s
      .replace(/^\.[/\\]/, "")
      .split(/[/\\]/)
      .pop() ?? s
  const regression =
    deps.regressionGate !== false && staleness ? JhRegression.registry(controller.regression) : undefined
  const now = deps.now ?? (() => Date.now())
  const checkTimeout = deps.checkTimeoutMs ?? JhVerifier.DEFAULT_TIMEOUT_MS
  const phaseGateOn = deps.phaseGate !== false && regression !== undefined
  const txEditsOn = deps.txEdits !== false && staleness !== undefined
  const SOURCE_EDIT_TOOLS = new Set(["write_file", "edit_file", "replace_lines"])

  const emit = (entry: JhLog.Entry): void => {
    const seqd = { ...entry, seq: seq++ } as JhLog.Sequenced
    logArr.push(seqd)
    deps.onLog?.(seqd)
  }
  let completionVerified = false
  const completionGateCheck = (
    nodeId: JhStep.StepID,
  ): Effect.Effect<{ readonly ok: true } | { readonly ok: false; readonly detail: string; readonly retry: boolean }> =>
    Effect.gen(function* () {
      if (!deps.completionGate) return { ok: true } as const
      const cap = deps.completionGateChecks ?? COMPLETION_GATE_MAX_CHECKS
      if (controller.gateChecks >= cap) {
        const detail = `the verification budget of ${controller.gateChecks} check(s) is spent; this run has no current passing verification, so the task cannot be reported complete`
        if (!controller.gateSpentLogged) {
          controller.gateSpentLogged = true
          emit({ type: "completion_gate", step: nodeId, ok: false, spent: true, detail })
        }
        return { ok: false, detail, retry: false } as const
      }
      controller.gateChecks++
      const verdict = yield* deps.completionGate()
      emit({ type: "completion_gate", step: nodeId, ok: verdict.ok, spent: false, detail: verdict.detail })
      if (verdict.ok) {
        completionVerified = true
        return { ok: true } as const
      }
      return { ok: false, detail: verdict.detail, retry: controller.gateChecks < cap } as const
    })
  const telemetryOf = (id: string): JhBudget.Telemetry => telemetry.get(id) ?? JhBudget.emptyTelemetry
  const updateTelemetry = (id: string, fn: (t: JhBudget.Telemetry) => JhBudget.Telemetry): void => {
    telemetry.set(id, fn(telemetryOf(id)))
  }
  const snapshot = (): State => ({
    controller: JhController.clone({
      ...controller,
      elapsedMs: elapsed(),
      staleness: staleness?.snapshot() ?? controller.staleness,
      regression: regression?.all() ?? controller.regression,
    }),
    tree,
    artifacts: deps.artifacts.snapshot(),
    log: [...logArr],
    telemetry: new Map(telemetry),
  })
  const report = (status: "done" | "blocked", reason?: string): Report => ({
    status,
    reason,
    state: snapshot(),
    keptBest: deps.keepBest !== false && controller.bestSnapshot !== undefined,
  })
  const checkpoint = (): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (deps.checkpoint) yield* deps.checkpoint(snapshot())
    })

  const contentFor = (id: string): string => {
    const s = deps.artifacts.get(id)
    return s ? s.content : "<artifact not yet produced>"
  }
  const goalOf = (nodeId: JhStep.StepID): string =>
    nodeId === tree.root ? task.goal : JhTree.get(tree, nodeId)!.draft.goal
  const buildContext = (nodeId: JhStep.StepID, extra?: string): string => {
    const cur = JhTree.get(tree, nodeId)!
    const closureIds = JhDataflow.closure(tree, nodeId)
    const directRefs = cur.draft.consumes ?? []
    const directIds = new Set(directRefs.map((r) => r.id))
    const direct = directRefs.map((r) => ({ id: r.id, type: r.type, content: contentFor(r.id) }))
    const transitive = [...closureIds]
      .filter((id) => !directIds.has(id))
      .map((id) => {
        const s = deps.artifacts.get(id)
        return {
          id,
          type: (s?.type ?? "text") as JhStep.ArtifactType,
          content: s ? s.content : "<artifact not yet produced>",
        }
      })
    const ancestorGoals = JhTree.ancestors(tree, nodeId).map((n) => n.draft.goal)
    const base = JhContext.assemble({
      taskGoal: task.goal,
      ancestorGoals,
      stepGoal: goalOf(nodeId),
      direct,
      transitive,
    })
    let fileBlock = ""
    if (deps.listFiles) {
      const files = deps.listFiles()
      if (files.length === 0) fileBlock = "\n\n# Working directory\n(no files yet)"
      else {
        const numbered = deps.numberedWorkspace !== false
        const rendered = renderFiles(files, { numbered, fullFiles: deps.fullFiles !== false }, workspaceBudget)
        const numNote = numbered ? " — each line is prefixed `N→` (the 1-based line number, for `replace_lines`)" : ""
        fileBlock = `\n\n# Working directory (the ACTUAL files on disk${numNote}; reference these exact names, and fix code here if a step failed)\n${rendered}`
      }
    }
    const outputBlock = controller.lastRunOutput
      ? `\n\n# Most recent program output (stdout, tail)\n\`\`\`\n${controller.lastRunOutput.length > 2000 ? controller.lastRunOutput.slice(-2000) : controller.lastRunOutput}\n\`\`\``
      : ""
    const revertBlock = controller.pendingRevertMessage
      ? `\n\n# ⚠️ Workspace restored by the harness\n${controller.pendingRevertMessage}`
      : ""
    controller.pendingRevertMessage = undefined
    let budgetBlock = ""
    if (deps.budgetAware !== false && deps.budget && deps.budget.wallMs > 0) {
      const frac = elapsed() / deps.budget.wallMs
      for (const th of [0.5, 0.75]) {
        if (frac >= th && !controller.firedBudget.has(th)) {
          controller.firedBudget.add(th)
          emit({ type: "budget_note", step: nodeId, fraction: th })
          budgetBlock =
            th >= 0.75
              ? "\n\n# ⏱ ~a quarter of the time budget remains\nGet an END-TO-END result NOW, even at REDUCED scope/precision (e.g. compute fewer digits first): a complete working pipeline you can VERIFY beats a perfect half. Finish it, verify, then improve only if time remains."
              : "\n\n# ⏱ ~half the time budget remains\nPrefer the SIMPLEST implementation that passes the tests; do NOT gold-plate individual components — an end-to-end working result matters far more than a perfect part."
        }
      }
    }
    const numericsBlock = controller.pendingNumericsHint
      ? `\n\n# Numerical-computation guidance (the output has stopped improving)\n${controller.pendingNumericsHint}`
      : ""
    controller.pendingNumericsHint = undefined
    const oracleBlock = controller.pendingOracleHint
      ? `\n\n# ⚡ THE TASK ORACLE: the task is ONE SMALL FIX from complete\n${controller.pendingOracleHint}\nDo EXACTLY this now — do not edit or build ANYTHING else first.`
      : ""
    controller.pendingOracleHint = undefined
    const full = `${base}${fileBlock}${outputBlock}${revertBlock}${budgetBlock}${numericsBlock}${oracleBlock}`
    return extra ? `${full}\n\n${extra}` : full
  }
  const renderWorkspaceFrom = (files: ReadonlyArray<{ readonly name: string; readonly content: string }>): string =>
    files.length === 0
      ? "(no files yet)"
      : files
          .map((f) => renderFileBlock(f.name, f.content, { numbered: false, fullFiles: deps.fullFiles !== false }))
          .join("\n\n")
  const renderWorkspace = (): string => renderWorkspaceFrom(deps.listFiles?.() ?? [])
  const renderWorkspaceForPrompt = (
    files: ReadonlyArray<{ readonly name: string; readonly content: string }>,
  ): string =>
    files.length === 0
      ? "(no files yet)"
      : renderFiles(files, { numbered: false, fullFiles: deps.fullFiles !== false }, workspaceBudget)
  const currentScore = (): number | undefined =>
    deps.taskComplete?.({ workspace: renderWorkspace(), lastOutput: controller.lastRunOutput }).score
  const sampleScore = (nodeId: JhStep.StepID): void => {
    const verdict = deps.taskComplete?.({ workspace: renderWorkspace(), lastOutput: controller.lastRunOutput })
    const s = verdict?.score
    if (verdict !== undefined) {
      if (verdict.done) controller.oracleDone = true
      const near = s !== undefined && s >= NEAR_DONE && !verdict.done
      if (near && deps.oracleHint !== false && controller.oracleHintArmed && verdict.detail) {
        controller.oracleHintArmed = false
        controller.pendingOracleHint = verdict.detail
        emit({ type: "oracle_hint", step: nodeId })
      }
      if (!near) controller.oracleHintArmed = true
    }
    if (s === undefined) return
    const improved = s > controller.bestScore
    const greenTiebreak = s === controller.bestScore && controller.lastSweepGreen > controller.bestSuiteGreen
    if (improved || greenTiebreak) {
      controller.bestScore = s
      controller.bestSuiteGreen = controller.lastSweepGreen
      controller.dropStreak = 0
      if (improved) {
        controller.scoreStagnant = 0
        controller.numericsArmed = true
        emit({ type: "scored", step: nodeId, score: s })
      }
      if (deps.keepBest !== false && deps.listFiles) {
        controller.bestSnapshot = deps
          .listFiles()
          .filter((f) => !f.content.startsWith("<compiled binary"))
          .map((f) => ({ name: f.name, content: f.content }))
      }
      return
    }
    controller.scoreStagnant++
    if (
      deps.restoreOnDrop !== false &&
      deps.keepBest !== false &&
      s < controller.bestScore &&
      controller.bestScore >= RESTORE_FLOOR
    ) {
      controller.dropStreak++
      if (controller.dropStreak >= DROP_RESTORE_AFTER) {
        controller.dropStreak = 0
        controller.pendingDropRestore = true
      }
    } else {
      controller.dropStreak = 0
    }
    const hintText = deps.numericsHintFor
      ? deps.numericsHintFor({ bestScore: controller.bestScore })
      : deps.numericsHint
    if (
      hintText &&
      controller.numericsArmed &&
      controller.bestScore >= NUMERIC_SCORE_FLOOR &&
      controller.scoreStagnant >= NUMERIC_PLATEAU
    ) {
      controller.numericsArmed = false
      controller.pendingNumericsHint = hintText
      emit({ type: "numerics_hint", step: nodeId })
    }
  }
  const restoreBest = (
    nodeId: JhStep.StepID,
    reason: "escalation" | "drop" | "final" = "escalation",
  ): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      if (deps.keepBest === false || !controller.bestSnapshot) return false
      const cur = currentScore()
      if (cur !== undefined && cur >= controller.bestScore) return false
      const beforeRestore = snapFiles()
      for (const f of controller.bestSnapshot)
        yield* deps.executor.run({
          tool: "write_file",
          args: { path: f.name, content: f.content },
          produces: [],
          cwd: deps.cwd,
        })
      if (staleness) staleness.recordAction({ tool: "write_file", ok: true, before: beforeRestore, after: snapFiles() })
      emit({ type: "restored_best", step: nodeId, score: controller.bestScore, reason })
      return true
    })
  const finalizeReport = (statusIn: "done" | "blocked", reasonIn?: string): Effect.Effect<Report> =>
    Effect.gen(function* () {
      let status = statusIn
      let reason = reasonIn
      if (status === "done" && deps.completionGate && !completionVerified) {
        emit({ type: "task_blocked", reason: "completion_unverified" })
        status = "blocked"
        reason = "completion_unverified"
      }
      if (status !== "done" && deps.keepBest !== false && controller.bestSnapshot && deps.listFiles) {
        const onDisk = new Map(deps.listFiles().map((f) => [f.name, f.content]))
        const drifted = controller.bestSnapshot.some((f) => {
          const cur = onDisk.get(f.name)
          return cur !== f.content && cur !== controller.lastGreenFiles?.get(f.name)
        })
        const cur = currentScore()
        if (drifted && (cur === undefined || cur >= controller.bestScore)) {
          const beforeRestore = snapFiles()
          for (const f of controller.bestSnapshot)
            yield* deps.executor.run({
              tool: "write_file",
              args: { path: f.name, content: f.content },
              produces: [],
              cwd: deps.cwd,
            })
          if (staleness)
            staleness.recordAction({ tool: "write_file", ok: true, before: beforeRestore, after: snapFiles() })
          emit({ type: "restored_best", step: tree.root, score: controller.bestScore, reason: "final" })
        }
      }
      yield* restoreBest(tree.root, "final")
      return report(status, reason)
    })
  const growFixNode = (
    parentID: JhStep.StepID,
    baseGoal: string,
    fullDetail: string,
    defaultSuccess: string,
    failingCommand?: string,
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (deps.rederive !== false && staleness && failingCommand) {
        const target = staleness.deepestSource(failingCommand, snapFiles())
        if (target && !controller.rederived.has(target)) {
          const n = (controller.rederivePressure.get(target) ?? 0) + 1
          controller.rederivePressure.set(target, n)
          if (n >= REDERIVE_AFTER) {
            controller.rederived.add(target)
            const rdGoal = `Component ${target} keeps FAILING its test after ${n} repeated fix attempts — patching it is not working. Write a COMPLETELY FRESH implementation of ${target} from first principles: do NOT read or patch the old code (it will be REPLACED), keep the SAME function signatures so everything that links against it still builds, and make it pass \`${failingCommand}\` AND the boundary cases (the largest operands your representation allows, a carry/borrow across the limb/digit boundary, and the zero/identity cases). Then the whole test suite re-runs.`
            const rdDraft: JhStep.StepDraft = {
              goal: rdGoal,
              size: "atomic",
              success: `${target} is re-implemented from scratch and its test passes`,
            }
            const appended = JhTree.appendChild(tree, parentID, rdDraft, maxDepth)
            if (!(appended instanceof JhTree.AttachError)) {
              tree = appended
              emit({ type: "rederived", step: parentID, file: target })
              emit({ type: "expanded", step: parentID, children: JhTree.get(tree, parentID)!.children.length })
              return
            }
            controller.rederived.delete(target)
          }
        }
      }
      const sig = errorSig(fullDetail)
      const prevBest = controller.lastFixBest.get(parentID) ?? Number.NEGATIVE_INFINITY
      const scoreImproved = controller.bestScore > prevBest
      controller.lastFixBest.set(parentID, controller.bestScore)
      const childCount = JhTree.get(tree, parentID)!.children.length
      let stage: JhLadder.Stage
      if (deps.ladder !== false) {
        const state = JhLadder.next(controller.ladders.get(parentID), { sig, scoreImproved })
        controller.ladders.set(parentID, state)
        stage = state.stage
        if (stage === "tweak" && isOpaqueCrash(fullDetail)) stage = "analyze"
      } else {
        stage = childCount >= ESCALATE_AFTER ? "rewrite" : "tweak"
      }
      const restored = stage !== "tweak" ? yield* restoreBest(parentID) : false
      const fix =
        deps.ladder !== false
          ? stageFixGoal(stage, baseGoal, fullDetail, deps.forcedAnalyze !== false)
          : { goal: fixNodeGoal(baseGoal, sig, childCount), analyze: false }
      const goal = restored
        ? `The best attempt so far (progress score ${controller.bestScore.toFixed(3)}) has been RESTORED to the working directory — improve on IT; do not start over. ${fix.goal}`
        : fix.goal
      const fixDraft: JhStep.StepDraft = {
        goal,
        size: "atomic",
        success: defaultSuccess,
        kind: fix.analyze ? "analyze" : undefined,
      }
      const appended = JhTree.appendChild(tree, parentID, fixDraft, maxDepth)
      if (!(appended instanceof JhTree.AttachError)) {
        tree = appended
        const newId = JhTree.get(tree, parentID)!.children.at(-1)
        if (fix.analyze && newId !== undefined) controller.analyzeNodes.add(newId)
        emit({ type: "expanded", step: parentID, children: JhTree.get(tree, parentID)!.children.length })
      }
    })
  const structuralFailRecover = (node: JhTree.Node, reason: string): Effect.Effect<void> =>
    Effect.gen(function* () {
      const parentID = JhTree.get(tree, node.id)?.parent
      if (deps.verifyGoal && parentID !== undefined && JhTree.size(tree) < maxTotalSteps) {
        tree = JhTree.setStatus(tree, node.id, "committed")
        emit({ type: "committed_best_effort", step: node.id, reason })
        yield* growFixNode(
          parentID,
          JhTree.get(tree, node.id)!.draft.goal,
          `the previous step could not be completed (${reason} — the model emitted an unusable reply); do the step's work now with a clean, well-formed single action`,
          "the step's goal is met",
        )
        yield* bubble(node.id)
      } else if (parentID === undefined && (deps.forceRootDecompose || deps.verifyGoal || deps.taskComplete)) {
        const ex = yield* Effect.exit(
          deps.introspect(
            buildPrompt(node.id, {
              allowDecomposition: false,
              formatReminder:
                'Emit exactly ONE atomic Step — a single tool call for the FIRST concrete action toward the task (NOT a multi-step plan). Fill: goal, size:"atomic", tool, args, check.',
            }),
          ),
        )
        if (Exit.isSuccess(ex)) {
          const parsed = JhExpander.parseReply(ex.value, { fallbackGoal: goalOf(node.id) })
          if (
            parsed.ok &&
            parsed.draft.size === "atomic" &&
            JhStep.structuralIssues(parsed.draft).filter((i) => i.severity === "error").length === 0
          ) {
            tree = JhTree.fill(tree, node.id, stripSubsteps(parsed.draft))
            emit({ type: "root_degraded", step: node.id })
            emit({ type: "introspected", step: node.id })
            yield* atomicLoop(node, parsed.draft)
            return
          }
        }
        blockNode(node, reason)
      } else {
        blockNode(node, reason)
      }
    })

  interface GoalVerdict {
    readonly achieved: boolean
    readonly missing: string
    readonly cached: boolean
    readonly evidenceFault: boolean
  }
  const runGoalCheck = (goal: string, applyEvidence: boolean): Effect.Effect<GoalVerdict> =>
    Effect.gen(function* () {
      const files = deps.listFiles?.() ?? []
      const workspace = renderWorkspaceFrom(files)
      const key = Hash.sha256(`${applyEvidence ? "E" : "-"}|${goal}|${workspace}|${controller.lastRunOutput}`)
      if (deps.goalCheckCache !== false) {
        const hit = controller.goalCheckCache.get(key)
        if (hit) return { ...hit, cached: true }
      }
      const gc = yield* Effect.exit(
        deps.introspect(
          JhExpander.goalCheckPrompt({
            goal,
            workspace: renderWorkspaceForPrompt(files),
            lastOutput: controller.lastRunOutput,
          }),
        ),
      )
      if (!Exit.isSuccess(gc))
        return {
          achieved: false,
          missing: "the goal-check could not run — the model call failed, so nothing verified this goal",
          cached: false,
          evidenceFault: true,
        }
      const parsed = JhExpander.parseGoalCheck(gc.value)
      let verdict = { achieved: parsed.achieved, missing: parsed.missing, evidenceFault: false }
      if (deps.evidence !== false && applyEvidence && parsed.achieved) {
        const ev = (parsed.evidence ?? "").replace(/\s+/g, " ").trim()
        const material = `${workspace}\n${controller.lastRunOutput}`.replace(/\s+/g, " ")
        if (ev.length === 0 || !material.includes(ev))
          verdict = {
            achieved: false,
            missing: "goal-check claimed success without verifiable evidence",
            evidenceFault: true,
          }
      }
      if (deps.goalCheckCache !== false) controller.goalCheckCache.set(key, verdict)
      return { ...verdict, cached: false }
    })
  const thinkFor = (
    nodeId: JhStep.StepID,
    kind: "decompose" | "recover" | "atomic",
    extraContext?: string,
  ): Effect.Effect<string | undefined> =>
    Effect.gen(function* () {
      const think = deps.think
      if (!think) return undefined
      if (deps.thinkOn && !deps.thinkOn.includes(kind)) return undefined
      const ex = yield* Effect.exit(
        think(
          JhExpander.thinkPrompt({
            taskGoal: task.goal,
            stepGoal: goalOf(nodeId),
            context: buildContext(nodeId, extraContext),
            kind,
            ...(deps.environment !== undefined ? { environment: deps.environment } : {}),
          }),
        ),
      )
      if (!Exit.isSuccess(ex)) {
        emit({ type: "think_failed", step: nodeId, reason: "llm_unreachable" })
        return undefined
      }
      const plan = JhExpander.boundPlan(ex.value)
      if (plan === "") {
        emit({ type: "think_failed", step: nodeId, reason: "empty" })
        return undefined
      }
      emit({ type: "planned", step: nodeId, kind, plan })
      return plan
    })

  const withPlan = (plan: string | undefined, extraContext?: string): string | undefined => {
    if (!plan) return extraContext
    const block = `YOUR PLAN FOR THIS STEP (you wrote this a moment ago — follow it):\n${plan}`
    return extraContext ? `${extraContext}\n\n${block}` : block
  }

  const buildPrompt = (
    nodeId: JhStep.StepID,
    opts: { allowDecomposition?: boolean; mustDecompose?: boolean; formatReminder?: string; extraContext?: string },
  ): JhExpander.PromptPair => {
    const cur = JhTree.get(tree, nodeId)!
    return JhExpander.introspectPrompt({
      taskGoal: task.goal,
      stepGoal: goalOf(nodeId),
      context: buildContext(nodeId, opts.extraContext),
      toolNames: deps.toolNames,
      allowDecomposition: opts.allowDecomposition ?? cur.depth < maxDepth,
      mustDecompose: opts.mustDecompose ?? false,
      formatReminder: opts.formatReminder,
      environment: deps.environment,
      lazyPlan: deps.lazyPlan !== false, // P3a: top-level-phases-only wording (false = wave-2)
    })
  }

  const bubble = (id: JhStep.StepID): Effect.Effect<void> =>
    Effect.gen(function* () {
      let childID: JhStep.StepID = id
      for (;;) {
        const child = JhTree.get(tree, childID)
        if (!child || child.parent === undefined) break
        const parentID = child.parent
        if (!JhTree.allChildrenCommitted(tree, parentID)) break
        if ((deps.verifyGoal || deps.taskComplete || deps.completionGate) && parentID === tree.root) break
        if (phaseGateOn && (yield* runPhaseGate(parentID))) return
        tree = JhTree.setStatus(tree, parentID, "committed")
        emit({ type: "committed", step: parentID })
        childID = parentID
      }
    })
  const blockNode = (node: JhTree.Node, reason: string): void => {
    controller.lastBlockReason = reason
    tree = JhTree.setStatus(tree, node.id, "blocked")
    emit({ type: "blocked", step: node.id, reason })
    const ancestors = JhTree.ancestors(tree, node.id)
    for (let i = ancestors.length - 1; i >= 0; i--) {
      tree = JhTree.setStatus(tree, ancestors[i]!.id, "blocked")
      emit({ type: "blocked", step: ancestors[i]!.id, reason: "child_blocked" })
    }
  }

  const decompose = (
    node: JhTree.Node,
    drafts: ReadonlyArray<JhStep.StepDraft>,
  ): Effect.Effect<"expanded" | "blocked"> =>
    Effect.gen(function* () {
      if (node.depth >= maxDepth) {
        blockNode(node, "depth_budget")
        return "blocked" as const
      }
      let current = drafts
      for (let attempt = 0; attempt < 2; attempt++) {
        const errors =
          node.id === tree.root
            ? []
            : JhDataflow.validate(current, deps.artifacts.ids()).filter((i) => i.code === "dangling_consumes")
        if (errors.length === 0) {
          let toAttach = current
          if (deps.lazyPlan !== false) {
            const { drafts: flat, discarded } = flattenTopLevel(current)
            if (discarded > 0) emit({ type: "flattened", step: node.id, discarded })
            toAttach = flat
          }
          const attached = JhTree.attach(tree, node.id, toAttach, maxDepth)
          if (attached instanceof JhTree.AttachError) {
            blockNode(node, attached.reason === "max_depth" ? "depth_budget" : `attach_${attached.reason}`)
            return "blocked" as const
          }
          tree = attached
          emit({ type: "expanded", step: node.id, children: toAttach.length })
          return "expanded" as const
        }
        emit({ type: "dataflow_rejected", step: node.id, issues: errors.map((e) => `${e.code}:${e.artifact}`) })
        if (attempt === 1) break
        const ex = yield* Effect.exit(
          deps.introspect(
            buildPrompt(node.id, { mustDecompose: true, formatReminder: JhExpander.dataflowRepairReminder(errors) }),
          ),
        )
        if (!Exit.isSuccess(ex)) {
          blockNode(node, "llm_unreachable")
          return "blocked" as const
        }
        const parsed = JhExpander.parseReply(ex.value, { fallbackGoal: goalOf(node.id) })
        if (!parsed.ok || !parsed.draft.substeps || parsed.draft.substeps.length === 0) {
          yield* structuralFailRecover(node, "dataflow")
          return "blocked" as const
        }
        current = parsed.draft.substeps
      }
      yield* structuralFailRecover(node, "dataflow")
      return "blocked" as const
    })

  const forceDecompose = (
    node: JhTree.Node,
    blockReasonIfAtomic: string,
    degradeToAtomic = false,
  ): Effect.Effect<"expanded" | "blocked" | "atomic"> =>
    Effect.gen(function* () {
      const forcePlan = yield* thinkFor(node.id, "decompose")
      const ex = yield* Effect.exit(
        deps.introspect(
          buildPrompt(node.id, {
            allowDecomposition: true,
            mustDecompose: true,
            ...(withPlan(forcePlan) !== undefined ? { extraContext: withPlan(forcePlan)! } : {}),
          }),
        ),
      )
      if (!Exit.isSuccess(ex)) {
        if (degradeToAtomic) return "atomic" as const
        blockNode(node, "llm_unreachable")
        return "blocked" as const
      }
      const parsed = JhExpander.parseReply(ex.value, { fallbackGoal: goalOf(node.id) })
      if (
        parsed.ok &&
        parsed.draft.size === "needs_decomposition" &&
        parsed.draft.substeps &&
        parsed.draft.substeps.length > 0
      ) {
        tree = JhTree.fill(tree, node.id, stripSubsteps(parsed.draft))
        emit({ type: "introspected", step: node.id })
        return yield* decompose(node, parsed.draft.substeps)
      }
      if (degradeToAtomic) return "atomic" as const
      blockNode(node, blockReasonIfAtomic)
      return "blocked" as const
    })

  const trySoftDecompose = (node: JhTree.Node): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      for (let attempt = 0; attempt < SOFT_DECOMPOSE_ATTEMPTS; attempt++) {
        const softPlan = yield* thinkFor(node.id, "decompose")
        const ex = yield* Effect.exit(
          deps.introspect(
            buildPrompt(node.id, {
              allowDecomposition: true,
              mustDecompose: true,
              ...(withPlan(softPlan) !== undefined ? { extraContext: withPlan(softPlan)! } : {}),
            }),
          ),
        )
        if (!Exit.isSuccess(ex)) continue
        const parsed = JhExpander.parseReply(ex.value, { fallbackGoal: goalOf(node.id) })
        const subs = parsed.ok && parsed.draft.size === "needs_decomposition" ? parsed.draft.substeps : undefined
        if (!subs || subs.length === 0) continue
        let toAttach: ReadonlyArray<JhStep.StepDraft> = subs
        if (deps.lazyPlan !== false) {
          const { drafts: flat, discarded } = flattenTopLevel(subs)
          if (discarded > 0) emit({ type: "flattened", step: node.id, discarded })
          toAttach = flat
        }
        const attached = JhTree.attach(tree, node.id, toAttach, maxDepth)
        if (attached instanceof JhTree.AttachError) continue
        tree = attached
        emit({ type: "introspected", step: node.id })
        emit({ type: "expanded", step: node.id, children: toAttach.length })
        return true
      }
      return false
    })

  interface SweepResult {
    readonly green: number
    readonly red: number
    readonly redTest?: { readonly command: string; readonly detail: string; readonly priorFailures: number }
    readonly skipped: ReadonlyArray<string>
    readonly suspectNote?: string
    readonly newlySuspect?: string
  }
  const regressionSweep = (): Effect.Effect<SweepResult> =>
    Effect.gen(function* () {
      if (!regression || !staleness) return { green: 0, red: 0, skipped: [] }
      const suspectOn = deps.suspectTests !== false
      const current = snapFiles()
      regression.prune((command) => staleness!.productPresent(command, current))
      const curDigest = staleness.sourceDigestNow(current)
      const staleAll = regression.staleTests(() => curDigest)
      if (staleAll.length === 0) return { green: 0, red: 0, skipped: [] }
      const stale = suspectOn ? [...staleAll.filter((t) => !t.suspect), ...staleAll.filter((t) => t.suspect)] : staleAll
      const budget = deps.maxSuiteMs ?? MAX_SUITE_MS
      const startMs = now()
      let green = 0
      let redTest: { readonly command: string; readonly detail: string; readonly priorFailures: number } | undefined
      const skipped: string[] = []
      let suspectNote: string | undefined
      let newlySuspect: string | undefined
      let ran = 0
      for (const t of stale) {
        if (ran > 0 && now() - startMs >= budget) {
          skipped.push(t.command)
          continue
        }
        ran++
        let curSnap = snapFiles()
        let buildErr: string | undefined
        for (const sp of staleness.staleChainFor(t.command, curSnap)) {
          if (!sp.rebuild) continue
          const rb = yield* deps.runner.run({ command: sp.rebuild, cwd: deps.cwd, timeoutMs: checkTimeout })
          const rbAfter = snapFiles()
          staleness.recordAction({
            tool: "run",
            ok: rb.exitCode === 0 && !rb.timedOut,
            command: sp.rebuild,
            before: curSnap,
            after: rbAfter,
          })
          curSnap = rbAfter
          if (rb.exitCode !== 0 || rb.timedOut) {
            buildErr = `the test's build/run chain FAILED after your edit:\n${rb.output.slice(-REGRESSION_TAIL)}`
            break
          }
        }
        let ok: boolean
        let detail: string
        if (buildErr !== undefined) {
          ok = false
          detail = buildErr
        } else {
          const r = yield* deps.runner.run({ command: t.command, cwd: deps.cwd, timeoutMs: checkTimeout })
          staleness.recordAction({
            tool: "run",
            ok: r.exitCode === 0 && !r.timedOut,
            command: t.command,
            before: curSnap,
            after: snapFiles(),
          })
          ok = r.exitCode === 0 && !r.timedOut && (t.expect ? r.output.includes(t.expect) : true)
          detail = r.timedOut ? `timed out\n${r.output.slice(-REGRESSION_TAIL)}` : r.output.slice(-REGRESSION_TAIL)
          if (ok && suspectOn && r.output.includes("implicit declaration")) regression.markUnsanitized(t.command)
        }
        regression.recordResult(t.command, ok, staleness.sourceDigestNow(snapFiles()))
        if (ok) {
          green++
          controller.scoreAtFirstFail.delete(t.command)
          continue
        }
        if (t.suspect) {
          suspectNote ??= `\n(note: the SUSPECT test \`${t.command}\` also failed — it is excluded from gating because it may itself be wrong; fix or replace it when convenient.)`
          continue
        }
        if (suspectOn) {
          if (t.failures === 0) controller.scoreAtFirstFail.set(t.command, controller.bestScore)
          const newFailures = t.failures + 1
          const ownFile = buildErr !== undefined ? exclusiveSourceIn(t.command, buildErr) : undefined
          const scoreGuard =
            controller.bestScore >= (controller.scoreAtFirstFail.get(t.command) ?? Number.POSITIVE_INFINITY)
          const suspicious =
            (t.unsanitized && newFailures >= 1) || ownFile !== undefined || (newFailures >= SUSPECT_AFTER && scoreGuard)
          if (suspicious) {
            regression.markSuspect(t.command)
            newlySuspect ??= t.command
            suspectNote ??= `\n(note: the test \`${t.command}\` was just marked SUSPECT${ownFile ? ` — its own file ${displayPath(ownFile)} does not build` : ""}; it is excluded from gating until fixed or replaced.)`
            continue
          }
        }
        redTest = { command: t.command, detail, priorFailures: t.failures }
        break
      }
      controller.lastSweepGreen = green
      return { green, red: redTest ? 1 : 0, redTest, skipped, suspectNote, newlySuspect }
    })

  const exclusiveSourceIn = (command: string, diagnostics: string): string | undefined => {
    if (!regression) return undefined
    const tokens = (cmd: string): Set<string> =>
      new Set(
        cmd
          .split(/[\s"'=]+/)
          .filter(Boolean)
          .map(baseName),
      )
    const key = JhRegression.normalizeCommand(command)
    const otherRefs = new Set<string>()
    for (const o of regression.all()) if (o.command !== key) for (const r of tokens(o.command)) otherRefs.add(r)
    const productish = /\.(exe|o|out|obj|dll|so|a|lib|dylib|class)$/i
    for (const r of tokens(command)) {
      if (!r.includes(".") || productish.test(r) || otherRefs.has(r)) continue
      if (diagnostics.includes(`${r}:`)) return r
    }
    return undefined
  }

  const runRegressionSuite = (
    nodeId: JhStep.StepID,
    changed: ReadonlyArray<string>,
  ): Effect.Effect<{ readonly result: JhVerifier.VerifyResult; readonly damage: boolean } | undefined> =>
    Effect.gen(function* () {
      if (!regression) return undefined
      const sweep = yield* regressionSweep()
      if (sweep.skipped.length > 0)
        emit({ type: "suite", step: nodeId, green: sweep.green, red: sweep.red, skipped: sweep.skipped.length })
      if (sweep.newlySuspect) yield* growTestFixNode(JhTree.get(tree, nodeId)?.parent ?? nodeId, sweep.newlySuspect)
      if (!sweep.redTest) return undefined
      emit({ type: "regression", step: nodeId, command: sweep.redTest.command, changed })
      const where = changed.length > 0 ? changed.join(", ") : "the file(s) you just edited"
      const budget = deps.maxSuiteMs ?? MAX_SUITE_MS
      const skipNote =
        sweep.skipped.length > 0
          ? `\n(note: ${sweep.skipped.length} other registered test(s) were not re-run this round due to the ${Math.round(budget / 1000)}s suite budget: ${sweep.skipped.join(", ")})`
          : ""
      const greenNote = sweep.green > 0 ? ` (${sweep.green} other registered test(s) still pass)` : ""
      const fresh = sweep.redTest.priorFailures === 0
      const compilerBroken = /(^|\s)([\w./\\-]+\.[a-z]{1,4}):\d+(:\d+)?:\s*(fatal\s+)?error/i.test(sweep.redTest.detail)
      const detail = fresh
        ? `REGRESSION: \`${sweep.redTest.command}\` passed before your edit and FAILS now — the change you just made to ${where} broke previously-verified behavior${greenNote}. Fix THOSE files${deps.toolNames.includes("git_revert") ? " (or git-revert)" : ""} before anything else. Test output: ${sweep.redTest.detail}${skipNote}${sweep.suspectNote ?? ""}`
        : `REGRESSION SUITE: \`${sweep.redTest.command}\` is STILL failing (round ${sweep.redTest.priorFailures + 1}) after your change to ${where}${greenNote} — keep working on exactly this. Test output: ${sweep.redTest.detail}${skipNote}${sweep.suspectNote ?? ""}`
      return { result: { ok: false, detail }, damage: fresh || compilerBroken }
    })

  const growTestFixNode = (parentID: JhStep.StepID, command: string): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (deps.suspectTests === false || controller.testFixGrown.has(command) || JhTree.size(tree) >= maxTotalSteps)
        return
      controller.testFixGrown.add(command)
      emit({ type: "suspect_test", step: parentID, command })
      const draft: JhStep.StepDraft = {
        goal: `The test run by \`${command}\` appears to be WRONG itself (it kept failing while the program's measured output improved, or the test's own file does not build). Re-derive the TEST: include the unit's real header, call the real functions with their real signatures, and use a SMALL hand-computable case whose expected value is definitely correct. Do NOT weaken it into a tautology — a trivial-but-correct case beats an impossible one. Then compile and run it until it passes.`,
        size: "atomic",
        success: "the replaced test compiles, runs, and passes",
      }
      const appended = JhTree.appendChild(tree, parentID, draft, maxDepth)
      if (!(appended instanceof JhTree.AttachError)) {
        tree = appended
        emit({ type: "expanded", step: parentID, children: JhTree.get(tree, parentID)!.children.length })
      }
    })

  const runPhaseGate = (nodeId: JhStep.StepID): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      if (!regression) return false
      const sweep = yield* regressionSweep()
      emit({ type: "suite", step: nodeId, green: sweep.green, red: sweep.red, skipped: sweep.skipped.length })
      if (sweep.newlySuspect) yield* growTestFixNode(nodeId, sweep.newlySuspect)
      if (!sweep.redTest) return false
      if (JhTree.size(tree) < maxTotalSteps) {
        const baseGoal = JhTree.get(tree, nodeId)!.draft.goal
        yield* growFixNode(
          nodeId,
          baseGoal,
          `this phase cannot complete while a previously-passing test fails: \`${sweep.redTest.command}\` — ${sweep.redTest.detail}${sweep.suspectNote ?? ""}`,
          "the previously-passing test passes again",
          sweep.redTest.command,
        )
      }
      return true
    })

  const atomicLoop = (node: JhTree.Node, initialDraft: JhStep.StepDraft): Effect.Effect<void> =>
    Effect.gen(function* () {
      let leaf = controller.leaves.get(node.id)
      if (!leaf) {
        leaf = {
          errorCounts: new Map(),
          lastFailDigest: undefined,
          lastFailDetail: "",
          budget: JhBudget.budgetFor(initialDraft.difficulty_prior ?? undefined, JhBudget.emptyTelemetry),
        }
        controller.leaves.set(node.id, leaf)
      }
      let draft = initialDraft
      let currentTool = draft.tool ?? ""
      let currentArgs: Readonly<Record<string, unknown>> = draft.args ?? {}
      let check: JhStep.Check = draft.check ?? { type: "artifact_present" }
      const budget = leaf.budget

      for (;;) {
        if (deps.budget && deps.budget.wallMs > 0 && elapsed() >= deps.budget.wallMs) return
        if (deps.aborted?.()) return
        updateTelemetry(node.id, (t) => ({ ...t, attempts: t.attempts + 1 }))
        const before = snapFiles()
        const editedFile =
          SOURCE_EDIT_TOOLS.has(currentTool) && typeof currentArgs.path === "string"
            ? String(currentArgs.path)
            : undefined
        const preImage =
          txEditsOn && editedFile
            ? deps.listFiles?.().find((f) => baseName(f.name) === baseName(editedFile))?.content
            : undefined
        emit({ type: "action", step: node.id, tool: currentTool })
        const coordBase =
          deps.coordMode !== false && currentTool === "edit_file" && editedFile ? baseName(editedFile) : undefined
        const coordIntercepted =
          coordBase !== undefined &&
          (controller.coordLocked.has(coordBase) ||
            (controller.editMissesTotal.get(coordBase) ?? 0) >= COORD_CUMULATIVE)
        const outOfVocabulary = currentTool !== "" && !deps.toolNames.includes(currentTool)
        const observation: JhBasicTools.Observation = outOfVocabulary
          ? {
              ok: false,
              output: `the tool "${currentTool}" is NOT AVAILABLE in this run; available tools: ${deps.toolNames.join(", ")}. Choose one of those.`,
              artifacts: new Map(),
            }
          : coordIntercepted
            ? {
                ok: false,
                output: `edit_file is DISABLED for ${coordBase} — your old_string did not match the file ${COORD_AFTER} times in a row. Use replace_lines {path, first_line, last_line, new_content} with the \`N→\` line numbers shown in the workspace view above; you do NOT need to reproduce the old text — the numbered lines are the ground truth.`,
                artifacts: new Map(),
              }
            : yield* deps.executor.run({
                tool: currentTool,
                args: currentArgs,
                produces: draft.produces ?? [],
                cwd: deps.cwd,
              })
        if (currentTool === "run" && observation.ok) {
          controller.lastRunOutput = observation.output
          sampleScore(node.id)
          if (controller.pendingDropRestore) {
            controller.pendingDropRestore = false
            const did = yield* restoreBest(node.id, "drop")
            if (did)
              controller.pendingRevertMessage = `your recent edits made the measured output WORSE — the harness has RESTORED the best-known state (progress score ${controller.bestScore.toFixed(3)}). Improve FROM this state with a SMALL, different change; do not repeat the reverted approach. (After any source edit, recompile before re-running.)`
          }
        }
        emit({ type: "observation", step: node.id, ok: observation.ok })
        if (staleness && !coordIntercepted)
          staleness.recordAction({
            tool: currentTool,
            ok: observation.ok,
            command: typeof currentArgs.command === "string" ? currentArgs.command : undefined,
            before,
            after: snapFiles(),
          })
        if (deps.coordMode !== false && editedFile) {
          const base = baseName(editedFile)
          if (
            currentTool === "edit_file" &&
            !coordIntercepted &&
            !observation.ok &&
            observation.output.startsWith("old_string not found in")
          ) {
            const n = (controller.editMisses.get(base) ?? 0) + 1
            controller.editMisses.set(base, n)
            const total = (controller.editMissesTotal.get(base) ?? 0) + 1
            controller.editMissesTotal.set(base, total)
            if ((n >= COORD_AFTER || total >= COORD_CUMULATIVE) && !controller.coordLocked.has(base)) {
              controller.coordLocked.add(base)
              emit({ type: "coord_mode", step: node.id, file: base })
            }
          } else if (SOURCE_EDIT_TOOLS.has(currentTool) && observation.ok) {
            controller.editMisses.delete(base)
            controller.coordLocked.delete(base)
          }
        }

        let txRejected: JhVerifier.VerifyResult | undefined
        let txSig: string | undefined
        if (txEditsOn && staleness && observation.ok && editedFile && preImage !== undefined) {
          const base = baseName(editedFile)
          if ((controller.gateRejects.get(base) ?? 0) >= GATE_YIELD_AFTER) {
            controller.gateRejects.delete(base)
            emit({ type: "gate_yielded", step: node.id, file: base })
          } else {
            const cmd = staleness.objectCompileFor(editedFile)
            if (cmd) {
              const beforeCompile = snapFiles()
              const rb = yield* deps.runner.run({ command: cmd, cwd: deps.cwd, timeoutMs: checkTimeout })
              staleness.recordAction({
                tool: "run",
                ok: rb.exitCode === 0 && !rb.timedOut,
                command: cmd,
                before: beforeCompile,
                after: snapFiles(),
              })
              if (rb.exitCode !== 0 || rb.timedOut) {
                const beforeRestore = snapFiles()
                yield* deps.executor.run({
                  tool: "write_file",
                  args: { path: editedFile, content: preImage },
                  produces: [],
                  cwd: deps.cwd,
                })
                staleness.recordAction({ tool: "write_file", ok: true, before: beforeRestore, after: snapFiles() })
                emit({ type: "edit_rejected", step: node.id, file: base })
                controller.gateRejects.set(base, (controller.gateRejects.get(base) ?? 0) + 1)
                txSig = `tx:${base}`
                txRejected = {
                  ok: false,
                  detail: `edit NOT applied — ${base} no longer compiles:\n${rb.output.slice(-REGRESSION_TAIL)}\nThe file is UNCHANGED (restored to the last version). Fix the compiler error above with a SMALLER edit, then reapply.`,
                }
              } else {
                controller.gateRejects.delete(base)
              }
            }
          }
        }

        let regressionPreempt: JhVerifier.VerifyResult | undefined
        let preemptDamage = false
        if (regression && observation.ok && !txRejected && SOURCE_EDIT_TOOLS.has(currentTool)) {
          const beforeHashes = new Map(before.map((f) => [f.name, f.hash]))
          const changed = snapFiles()
            .filter((f) => beforeHashes.get(f.name) !== f.hash)
            .map((f) => f.name)
          const preempt = yield* runRegressionSuite(node.id, changed)
          regressionPreempt = preempt?.result
          preemptDamage = preempt?.damage ?? false
        }

        let noCountSig = false
        let vr: JhVerifier.VerifyResult
        if (txRejected) {
          vr = txRejected
        } else if (regressionPreempt) {
          vr = regressionPreempt
        } else if (observation.ok) {
          const declared = draft.produces ?? []
          const produced: JhVerifier.Produced =
            declared.length === 0
              ? "none_declared"
              : declared.every((p) => {
                    const c = observation.artifacts.get(p.id)
                    return c !== undefined && c.length > 0
                  })
                ? "present"
                : "missing"
          const checkCommand = "command" in check ? check.command : undefined
          let curSnap = snapFiles()
          let short: JhVerifier.VerifyResult | undefined
          if (staleness && checkCommand !== undefined) {
            const staleToRebuild =
              deps.targetedRebuild === false
                ? staleness.allStale(curSnap)
                : staleness.staleChainFor(checkCommand, curSnap)
            for (const sp of staleToRebuild) {
              if (sp.rebuild === checkCommand) continue
              if (sp.rebuild) {
                emit({ type: "refreshed", step: node.id, command: sp.rebuild })
                const rb = yield* deps.runner.run({ command: sp.rebuild, cwd: deps.cwd, timeoutMs: checkTimeout })
                const rbAfter = snapFiles()
                staleness.recordAction({
                  tool: "run",
                  ok: rb.exitCode === 0 && !rb.timedOut,
                  command: sp.rebuild,
                  before: curSnap,
                  after: rbAfter,
                })
                curSnap = rbAfter
                if (rb.exitCode !== 0 || rb.timedOut) {
                  short = {
                    ok: false,
                    detail: `REBUILD FAILED — the edited source no longer compiles:\n${rb.output.slice(-2000)}`,
                  }
                  break
                }
              } else {
                short = {
                  ok: false,
                  detail: `STALE ARTIFACT — ${displayPath(sp.file)} was built before the latest source edits; rebuild it (recompile) before re-checking`,
                }
                noCountSig = true
                break
              }
            }
          }
          if (short) {
            vr = short
          } else if (
            staleness &&
            leaf.lastFailDigest !== undefined &&
            staleness.checkDigest(check, curSnap) === leaf.lastFailDigest
          ) {
            vr = {
              ok: false,
              detail: `${leaf.lastFailDetail}\n(nothing has changed since the last attempt — a repeat run cannot pass; change the source or the command)`,
            }
          } else {
            vr = yield* JhVerifier.verify({
              check,
              cwd: deps.cwd,
              runner: deps.runner,
              fileExists: (rel) => deps.fileExists(rel, deps.cwd),
              ...(deps.filePresence === undefined
                ? {}
                : { filePresence: (rel: string) => deps.filePresence!(rel, deps.cwd) }),
              produced,
              defaultTimeoutMs: checkTimeout,
            })
            if (vr.runOutput !== undefined) controller.lastRunOutput = vr.runOutput
            if (staleness && checkCommand !== undefined)
              staleness.recordAction({
                tool: "run",
                ok: vr.ok,
                command: checkCommand,
                before: curSnap,
                after: snapFiles(),
              })
            if (staleness && !vr.ok && vr.inconclusive !== true) {
              leaf.lastFailDigest = staleness.checkDigest(check, curSnap)
              leaf.lastFailDetail = vr.detail
            }
          }
        } else {
          vr = { ok: false, detail: observation.output }
        }
        const vacuousArtifact = check.type === "artifact_present" && vr.inconclusive === true && !vr.ok
        if (
          (vr.ok || vacuousArtifact) &&
          deps.verifyGoal &&
          (check.type === "artifact_present" || check.type === "file_exists")
        ) {
          const res = yield* runGoalCheck(goalOf(node.id), false)
          const marker = res.cached ? " (cached — state unchanged)" : ""
          if (!res.achieved) {
            vr = {
              ok: false,
              detail:
                (res.evidenceFault
                  ? res.missing || "goal-check claimed success without verifiable evidence"
                  : `goal not yet achieved — ${res.missing || "the deliverable is not produced/verified"}`) + marker,
            }
            if (res.evidenceFault) noCountSig = true
          } else if (res.cached || vacuousArtifact) {
            vr = { ok: true, detail: "goal achieved" + marker }
          }
        }
        if (vr.ok && controller.analyzeNodes.has(node.id) && !hasInstrumentation(controller.lastRunOutput)) {
          vr = {
            ok: false,
            detail:
              "no labeled intermediate values (NAME=value lines) in the output — add the printf instrumentation, recompile, and run",
          }
        }
        if (vr.ok && node.id === tree.root && deps.taskComplete) {
          const tc = deps.taskComplete({ workspace: renderWorkspace(), lastOutput: controller.lastRunOutput })
          if (!tc.done) vr = { ok: false, detail: `the whole task is not done yet — ${tc.detail}` }
        }
        if (vr.ok && node.id === tree.root && deps.completionGate) {
          const gate = yield* completionGateCheck(node.id)
          if (!gate.ok) vr = { ok: false, detail: `the whole task is not VERIFIED complete yet — ${gate.detail}` }
        }
        emit({ type: "verification", step: node.id, ok: vr.ok, detail: vr.detail })
        if (vr.ok && deps.keepBest !== false && deps.listFiles)
          controller.lastGreenFiles = new Map(
            deps
              .listFiles()
              .filter((f) => !f.content.startsWith("<compiled binary"))
              .map((f) => [f.name, f.content]),
          )

        if (vr.ok) {
          controller.buildDamage = 0
          if (
            regression &&
            staleness &&
            (check.type === "run" || check.type === "output_equals") &&
            staleness.referencesProduct(check.command)
          ) {
            const key = JhRegression.normalizeCommand(check.command)
            const first = !regression.all().some((t) => t.command === key)
            regression.register({
              command: check.command,
              expect: check.type === "run" ? check.expect : check.expected,
              depsDigest: staleness.sourceDigestNow(snapFiles()),
            })
            if (first) emit({ type: "test_registered", step: node.id, command: key })
          }
          for (const p of draft.produces ?? []) {
            const content = observation.artifacts.get(p.id)
            if (content !== undefined) deps.artifacts.put(p, content)
          }
          tree = JhTree.setStatus(tree, node.id, "committed")
          emit({ type: "committed", step: node.id })
          yield* bubble(node.id)
          yield* checkpoint()
          return
        }

        updateTelemetry(node.id, (t) => ({ ...t, verifierFails: t.verifierFails + 1 }))
        const sig = txSig ?? (coordIntercepted ? `coord:${coordBase}` : errorSig(vr.detail))
        let seen = leaf.errorCounts.get(sig) ?? 0
        if (!noCountSig) {
          seen += 1
          leaf.errorCounts.set(sig, seen)
        }
        const stuck = seen >= STUCK_REPEATS
        const attempts = telemetryOf(node.id).attempts

        if (
          deps.neverGreen !== false &&
          staleness &&
          !txRejected &&
          !regressionPreempt &&
          (check.type === "run" || check.type === "output_equals") &&
          staleness.referencesProduct(check.command)
        ) {
          const key = JhRegression.normalizeCommand(check.command)
          const registeredAlready = regression?.all().some((t) => t.command === key) ?? false
          if (!registeredAlready && !controller.neverGreenGrown.has(key)) {
            const digestNow = staleness.sourceDigestNow(snapFiles())
            const detailNow = vr.detail.slice(0, 400)
            const prev = controller.neverGreenFails.get(key)
            if (!prev || prev.detail !== detailNow) {
              controller.neverGreenFails.set(key, { detail: detailNow, count: 1, lastDigest: digestNow })
            } else if (prev.lastDigest !== digestNow) {
              prev.count += 1
              prev.lastDigest = digestNow
              const parentID = JhTree.get(tree, node.id)?.parent
              if (prev.count >= NEVERGREEN_AFTER && parentID !== undefined && JhTree.size(tree) < maxTotalSteps) {
                controller.neverGreenGrown.add(key)
                const ngDraft: JhStep.StepDraft = {
                  goal: `The check \`${check.command}\` has FAILED IDENTICALLY across ${prev.count} different versions of the source — the TEST'S EXPECTED VALUES are the likely bug (hand-computed constants are error-prone; the program may already be CORRECT). Re-derive the TEST, not the source: recompute every expected value from FIRST PRINCIPLES, digit by digit — or REPLACE the case with one whose answer is trivially checkable (e.g. 1+1, 10/3, one small carry). A small correct case beats an impressive wrong one. Then re-run the check.`,
                  size: "atomic",
                  success: "the check passes with honestly re-derived expected values",
                }
                const appended = JhTree.appendChild(tree, parentID, ngDraft, maxDepth)
                if (!(appended instanceof JhTree.AttachError)) {
                  tree = appended
                  emit({ type: "test_never_green", step: node.id, command: key })
                  emit({ type: "expanded", step: parentID, children: JhTree.get(tree, parentID)!.children.length })
                }
              }
            }
          }
        }

        const buildDamaged =
          !txRejected &&
          SOURCE_EDIT_TOOLS.has(currentTool) &&
          (regressionPreempt !== undefined
            ? preemptDamage
            : vr.detail.startsWith("REBUILD FAILED") || check.type === "compile")
        controller.buildDamage = buildDamaged ? controller.buildDamage + 1 : 0
        if (
          deps.autoRevert !== false &&
          deps.revertWorkspace &&
          !controller.autoRevertFailed &&
          controller.buildDamage >= AUTO_REVERT_AFTER
        ) {
          const beforeRevert = snapFiles()
          const rv = yield* deps.revertWorkspace!()
          if (rv.ok) {
            controller.buildDamage = 0
            emit({ type: "reverted", step: node.id, reason: sig })
            if (staleness)
              staleness.recordAction({ tool: "write_file", ok: true, before: beforeRevert, after: snapFiles() })
            controller.pendingRevertMessage =
              "IMPORTANT: your last edits kept breaking the build and could not be repaired — the harness has RESTORED the last verified working state. The files are exactly as they were after the last successful step. Do NOT retry the same edit. Make a SMALLER, DIFFERENT change (one function, a few lines at a time), recompile, and verify it before editing anything else."
          } else {
            controller.autoRevertFailed = true
            emit({ type: "reverted", step: node.id, reason: `revert unavailable — ${rv.detail}` })
          }
        }

        if (attempts > budget && (stuck || attempts >= EXPLORE_CAP)) {
          const parentID = JhTree.get(tree, node.id)?.parent
          if (deps.verifyGoal && parentID !== undefined && JhTree.size(tree) < maxTotalSteps) {
            tree = JhTree.setStatus(tree, node.id, "committed")
            emit({ type: "committed_best_effort", step: node.id, reason: errorSig(vr.detail) })
            yield* growFixNode(
              parentID,
              node.draft.goal,
              vr.detail,
              node.draft.success ?? "the step's goal is met",
              "command" in check ? check.command : undefined,
            )
            yield* bubble(node.id)
            yield* checkpoint()
            return
          }
          const rootRescue =
            parentID === undefined && (deps.verifyGoal || deps.taskComplete) && JhTree.size(tree) < maxTotalSteps
          if (node.depth < maxDepth) {
            const outcome = yield* forceDecompose(node, "budget", rootRescue)
            if (outcome === "atomic") {
              emit({ type: "root_extended", step: node.id, reason: errorSig(vr.detail) })
              yield* growFixNode(
                node.id,
                node.draft.goal,
                vr.detail,
                node.draft.success ?? "the step's goal is met",
                "command" in check ? check.command : undefined,
              )
            }
          } else {
            blockNode(node, "budget")
          }
          yield* checkpoint()
          return
        }

        const actionDesc =
          currentTool === "write_file"
            ? `write_file ${displayPath(String(currentArgs.path ?? "?"))}`
            : typeof currentArgs.command === "string"
              ? currentArgs.command
              : JSON.stringify(currentArgs).slice(0, 200)
        const coordEdit = deps.numberedWorkspace !== false && deps.toolNames.includes("replace_lines")
        const revertHint = deps.toolNames.includes("git_revert")
          ? [
              "- An edit left the file WORSE and you cannot repair it → `git_revert` to roll the file back to the last verified state, then try a DIFFERENT edit.",
            ]
          : []
        const editHint = coordEdit
          ? "use `replace_lines {path, first_line, last_line, new_content}` addressing the `N→` line numbers shown above (the RELIABLE way to change specific lines — you do NOT have to reproduce the old text), or `edit_file` only for a SHORT, unique, easy-to-quote string"
          : "make a SURGICAL `edit_file` on the SPECIFIC line(s) named in the error (a targeted old_string→new_string on the code shown above)"
        const instrument = deps.forcedAnalyze !== false
        const kindBullets = instrument
          ? [
              `- SOURCE-CODE error (a compile/runtime error in a file) → ${editHint}. Do NOT rewrite the whole file — \`write_file\` is ONLY for creating a file that does not exist yet.`,
              `- The program RAN but produced WRONG output (the check expected one value and got another) → ONE function's logic is buggy. Fix just that function (${coordEdit ? "`replace_lines` by coordinate, or `edit_file`" : "`edit_file`"}) — re-emitting the entire file discards code you already verified and silently reintroduces bugs. NOTE: after ANY source edit the compiled program is STALE — your very next steps must REBUILD it (a \`run\` step with the build command) and then re-run, before checking output again.`,
              ...revertHint,
              "- The goal needs a file a COMMAND produces (the built program, a generated output) → `run` that command exactly as the execution-environment notes above describe (shell, PATH, working directory).",
              "- The command itself was wrong (missing PATH, wrong path/filename, bad shell syntax) → a corrected `run` command, again per the environment notes above.",
            ]
          : [
              `- The check rejected a specific PART of what you produced → name that part and change ONLY it (${coordEdit ? "`replace_lines` by coordinate, or `edit_file`" : "`edit_file`"}). Do NOT rewrite the whole file — \`write_file\` is ONLY for creating a file that does not exist yet, and re-emitting everything discards the parts already verified.`,
              "- The check compared your output against what the goal asks for and it differed → the difference names the passage, section or value at fault; fix that one thing, then re-verify.",
              ...revertHint,
              "- The goal needs a file a COMMAND produces → `run` that command exactly as the execution-environment notes above describe.",
              "- The command itself was wrong (wrong path/filename, bad shell syntax) → a corrected `run` command, again per the environment notes above.",
            ]
        const recovery = [
          "The previous action did NOT achieve this step's goal yet:",
          `  action: ${currentTool} — ${actionDesc}`,
          `  result/error: ${vr.detail}`,
          "The working-directory files with their CURRENT contents are shown above. Emit exactly ONE atomic Step for the SINGLE next action that makes real progress toward the goal:",
          ...kindBullets,
          `Do NOT repeat the exact action that just failed, and do NOT rewrite the whole ${instrument ? "program" : "piece"} — if re-running gave the same wrong result, change the SPECIFIC ${instrument ? "buggy code" : "offending part"} ${coordEdit ? "with `replace_lines`" : "with edit_file"}.`,
        ].join("\n")
        const recoverPlan = yield* thinkFor(node.id, "recover", recovery)
        const ex = yield* Effect.exit(
          deps.introspect(buildPrompt(node.id, { extraContext: withPlan(recoverPlan, recovery)! })),
        )
        if (Exit.isSuccess(ex)) {
          const parsed = JhExpander.parseReply(ex.value, { fallbackGoal: goalOf(node.id) })
          if (
            parsed.ok &&
            parsed.draft.size === "atomic" &&
            JhStep.structuralIssues(parsed.draft).filter((i) => i.severity === "error").length === 0
          ) {
            draft = parsed.draft
            currentTool = parsed.draft.tool ?? currentTool
            currentArgs = parsed.draft.args ?? currentArgs
            if (parsed.draft.check && checkRank(parsed.draft.check) >= checkRank(check)) check = parsed.draft.check
            tree = JhTree.fill(tree, node.id, stripSubsteps(parsed.draft))
            emit({ type: "introspected", step: node.id })
          }
        }
      }
    })

  const processNode = (node: JhTree.Node): Effect.Effect<void> =>
    Effect.gen(function* () {
      const allowDecomposition = node.depth < maxDepth
      let draft: JhStep.StepDraft | undefined
      let reminder: string | undefined
      const maxAttempts = node.id === tree.root ? ROOT_INTROSPECT_ATTEMPTS : 2
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const notLast = attempt < maxAttempts - 1
        const mainPlan = yield* thinkFor(node.id, allowDecomposition ? "decompose" : "atomic")
        const ex = yield* Effect.exit(
          deps.introspect(
            buildPrompt(node.id, {
              allowDecomposition,
              mustDecompose: false,
              formatReminder: reminder,
              ...(withPlan(mainPlan) !== undefined ? { extraContext: withPlan(mainPlan)! } : {}),
            }),
          ),
        )
        if (!Exit.isSuccess(ex)) {
          if (notLast) {
            reminder = undefined
            continue
          }
          blockNode(node, "llm_unreachable")
          return
        }
        const parsed = JhExpander.parseReply(ex.value, { fallbackGoal: goalOf(node.id) })
        if (!parsed.ok) {
          emit({ type: "parse_failed", step: node.id, issue: parsed.issue })
          updateTelemetry(node.id, (t) => ({ ...t, parseFails: t.parseFails + 1 }))
          if (notLast) {
            reminder = `Your previous reply could not be parsed — ${parsed.issue}. Output exactly ONE \`\`\`json object; fix the specific problem above.`
            continue
          }
          yield* structuralFailRecover(node, "unparseable")
          return
        }
        const errs = JhStep.structuralIssues(parsed.draft).filter((i) => i.severity === "error")
        if (errs.length > 0) {
          emit({ type: "structural_rejected", step: node.id, codes: errs.map((e) => e.code) })
          if (notLast) {
            reminder = `Your step was malformed (${errs.map((e) => e.code).join(", ")}). Fix it and re-emit exactly one json object.`
            continue
          }
          yield* structuralFailRecover(node, "malformed_step")
          return
        }
        draft = parsed.draft
        break
      }
      if (!draft) return

      tree = JhTree.fill(tree, node.id, stripSubsteps(draft))
      emit({ type: "introspected", step: node.id })
      if (draft.research_needed) emit({ type: "research_flagged", step: node.id })

      if (draft.size === "needs_decomposition") {
        if (deps.lazyPlan !== false && node.depth >= maxDepth) {
          emit({ type: "depth_degraded", step: node.id })
          const ex2 = yield* Effect.exit(
            deps.introspect(
              buildPrompt(node.id, {
                allowDecomposition: false,
                formatReminder:
                  "You are at the MAXIMUM planning depth — emit exactly ONE atomic Step (a single tool call) that makes progress on this goal; do NOT decompose further.",
              }),
            ),
          )
          if (Exit.isSuccess(ex2)) {
            const parsed2 = JhExpander.parseReply(ex2.value, { fallbackGoal: goalOf(node.id) })
            if (
              parsed2.ok &&
              parsed2.draft.size === "atomic" &&
              JhStep.structuralIssues(parsed2.draft).filter((i) => i.severity === "error").length === 0
            ) {
              tree = JhTree.fill(tree, node.id, stripSubsteps(parsed2.draft))
              emit({ type: "introspected", step: node.id })
              yield* atomicLoop(node, parsed2.draft)
              return
            }
          }
          yield* structuralFailRecover(node, "depth_degraded")
          return
        }
        yield* decompose(node, draft.substeps ?? [])
        return
      }

      if (deps.forceRootDecompose && node.depth === 0 && node.depth < maxDepth && (yield* trySoftDecompose(node))) {
        yield* checkpoint()
        return
      }

      const parent = node.parent === undefined ? undefined : tree.nodes.get(node.parent)
      const siblingDrafts =
        parent?.children.flatMap((childID) => {
          const child = tree.nodes.get(childID)
          return child === undefined ? [] : [child.draft]
        }) ?? []
      const measured = {
        cardinality: JhDataflow.cardinality(tree, node.id),
        density: JhDataflow.density(siblingDrafts),
      }
      if (JhBudget.shouldForceSplit(deps.trigger, measured) && node.depth < maxDepth) {
        if (deps.noForceSplit !== false && deps.lazyPlan !== false) {
          emit({
            type: "forced_split_advisory",
            step: node.id,
            cardinality: measured.cardinality,
            density: measured.density,
          })
          // fall through to atomicLoop below — no forced decomposition
        } else {
          emit({ type: "forced_split", step: node.id, cardinality: measured.cardinality, density: measured.density })
          const outcome = yield* forceDecompose(node, "cannot_split", true)
          if (outcome !== "atomic") {
            yield* checkpoint()
            return
          }
          emit({ type: "split_degraded", step: node.id })
          // fall through to atomicLoop(node, draft) below
        }
      }

      yield* atomicLoop(node, draft)
    })

  return Effect.gen(function* () {
    if (!resume) emit({ type: "task_started", goal: task.goal })

    for (;;) {
      if (deps.budget && deps.budget.wallMs > 0 && elapsed() >= deps.budget.wallMs) {
        emit({ type: "task_blocked", reason: "wall_exhausted" })
        return yield* finalizeReport("blocked", "wall_exhausted")
      }
      if (deps.aborted?.()) {
        emit({ type: "task_blocked", reason: "aborted" })
        return yield* finalizeReport("blocked", "aborted")
      }
      if (controller.oracleDone && deps.taskComplete) {
        const tc = deps.taskComplete({ workspace: renderWorkspace(), lastOutput: controller.lastRunOutput })
        if (tc.done && (yield* completionGateCheck(tree.root)).ok) {
          tree = JhTree.setStatus(tree, tree.root, "committed")
          emit({ type: "oracle_done", step: tree.root })
          emit({ type: "committed", step: tree.root })
          emit({ type: "task_done" })
          return yield* finalizeReport("done")
        }
        controller.oracleDone = false
      }
      if (++controller.guard > (maxTotalSteps + 8) * 16) {
        emit({ type: "task_blocked", reason: "loop_guard" })
        return yield* finalizeReport("blocked", "loop_guard")
      }
      if (JhTree.size(tree) > maxTotalSteps) {
        emit({ type: "task_blocked", reason: "step_budget" })
        return yield* finalizeReport("blocked", "step_budget")
      }
      const node = JhTree.nextPending(tree)
      if (!node) {
        const root = JhTree.get(tree, tree.root)
        if (root && root.status === "committed") {
          if (!completionVerified) {
            const gate = yield* completionGateCheck(tree.root)
            if (!gate.ok) {
              emit({ type: "task_blocked", reason: "completion_unverified" })
              return yield* finalizeReport("blocked", "completion_unverified")
            }
          }
          emit({ type: "task_done" })
          return yield* finalizeReport("done")
        }
        if (
          root &&
          (deps.verifyGoal || deps.taskComplete || deps.completionGate) &&
          root.status === "expanded" &&
          JhTree.allChildrenCommitted(tree, tree.root)
        ) {
          if (phaseGateOn && (yield* runPhaseGate(tree.root))) continue
          let verdict: { achieved: boolean; missing: string }
          let cachedMarker = ""
          if (deps.taskComplete) {
            const tc = deps.taskComplete({ workspace: renderWorkspace(), lastOutput: controller.lastRunOutput })
            verdict = { achieved: tc.done, missing: tc.detail }
          } else if (deps.verifyGoal) {
            const res = yield* runGoalCheck(task.goal, true)
            verdict = { achieved: res.achieved, missing: res.missing }
            if (res.cached) cachedMarker = " (cached — state unchanged)"
          } else {
            verdict = { achieved: true, missing: "" }
          }
          if (deps.taskComplete || deps.verifyGoal)
            emit({
              type: "verification",
              step: tree.root,
              ok: verdict.achieved,
              detail:
                (verdict.achieved ? "task goal achieved" : `task goal NOT achieved — ${verdict.missing}`) +
                cachedMarker,
            })
          if (verdict.achieved) {
            const gate = yield* completionGateCheck(tree.root)
            if (!gate.ok) {
              if (gate.retry && JhTree.size(tree) < maxTotalSteps) {
                const gBefore = JhTree.get(tree, tree.root)!.children.length
                yield* growFixNode(tree.root, task.goal, gate.detail, "the project's own verification commands pass")
                if (JhTree.get(tree, tree.root)!.children.length > gBefore) continue
              }
              emit({ type: "task_blocked", reason: "completion_unverified" })
              return yield* finalizeReport("blocked", "completion_unverified")
            }
            tree = JhTree.setStatus(tree, tree.root, "committed")
            emit({ type: "committed", step: tree.root })
            emit({ type: "task_done" })
            return yield* finalizeReport("done")
          }
          if (JhTree.size(tree) < maxTotalSteps) {
            const beforeCount = JhTree.get(tree, tree.root)!.children.length
            yield* growFixNode(
              tree.root,
              task.goal,
              verdict.missing || "the deliverable is missing or incorrect",
              "the task's deliverable is produced and verified correct",
            )
            if (JhTree.get(tree, tree.root)!.children.length > beforeCount) continue
          }
          emit({ type: "task_blocked", reason: "goal_unmet" })
          return yield* finalizeReport("blocked", "goal_unmet")
        }
        const reason = controller.lastBlockReason ?? "no_progress"
        emit({ type: "task_blocked", reason })
        return yield* finalizeReport("blocked", reason)
      }
      yield* processNode(node)
    }
  })
}
