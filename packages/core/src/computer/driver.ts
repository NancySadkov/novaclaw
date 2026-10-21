export * as ComputerDriver from "./driver"

import { Duration, Effect } from "effect"
import { ComputerActions } from "./actions"
import { ComputerEvidence } from "./evidence"
import type { ComputerLedger } from "./ledger"
import { ComputerLoop } from "./loop"
import type { ComputerPrompt } from "./prompt"
import { displayPath } from "../util/path"



export type CaptureScope = "frame" | "watch"

export interface CaptureRequest {
  readonly path: string
  readonly scope: CaptureScope
  readonly label: string
  readonly region?: ComputerActions.Region
  readonly argv: ReadonlyArray<ReadonlyArray<string>>
  readonly env: Readonly<Record<string, string>>
  readonly wantsImage: boolean
}

export interface CaptureFile {
  readonly digest: string
  readonly mtimeMs: number
  readonly size: number
  readonly image?: ComputerPrompt.Image
}

export interface CaptureOutcome {
  readonly exitCode: number
  readonly stderr?: string
  readonly file?: CaptureFile
}

export interface ActRequest {
  readonly action: ComputerActions.Action
  readonly argv: ReadonlyArray<ReadonlyArray<string>>
  readonly env: Readonly<Record<string, string>>
}

export type ActOutcome = { readonly ok: true } | { readonly ok: false; readonly reason: string }

export interface CheckpointVerifyRequest {
  readonly verifierID: string
  readonly checkpoint: ComputerLoop.Checkpoint
  readonly step: number
}

export type CheckpointVerifyOutcome =
  | { readonly result: "pass" | "fail"; readonly evidence: string }
  | { readonly result: "unavailable"; readonly evidence: string }

export type AskKind = "planner" | "grounder" | "preaction-critic" | "adjudicator"

export interface AskRequest {
  readonly kind: AskKind
  readonly prompt: ComputerPrompt.Prompt
}

export type AskOutcome =
  | { readonly ok: true; readonly text: string; readonly promptTokens?: number }
  | { readonly ok: false; readonly reason: string }

export interface Deps {
  readonly capture: (request: CaptureRequest) => Effect.Effect<CaptureOutcome>
  readonly act: (request: ActRequest) => Effect.Effect<ActOutcome>
  readonly ask: (request: AskRequest) => Effect.Effect<AskOutcome>
  readonly verifyCheckpoint?: (request: CheckpointVerifyRequest) => Effect.Effect<CheckpointVerifyOutcome>
  readonly captureDir: string
  readonly runId: string
  readonly capturePathFor?: (input: {
    readonly step: number
    readonly seq: number
    readonly label: string
    readonly extension: string
  }) => string
  readonly now?: () => number
  readonly sleep?: (ms: number) => Effect.Effect<void>
  readonly settleDelayMs?: number
  readonly freshnessToleranceMs?: number
  readonly maxCommands?: number
}


export const DEFAULT_SETTLE_DELAY_MS = 400

export const FRESHNESS_TOLERANCE_MS = 2_000

export const COMMANDS_PER_STEP_CEILING = 12

export const NOT_TAKEN =
  "not taken — a pre-action watch capture failed, so the action was NOT executed and the screen was " +
  "not touched. There is nothing to compare, and nothing happened to compare it against."

const SHARED_PATH_REFUSAL =
  "the loop tried to capture to the CONFIGURED screenshot path. That path is shared with the " +
  "`computer` tool and is overwritten in place, so a failed capture there leaves the previous frame " +
  "and its digest reads as an unchanged screen (G2). Every loop capture must go to a path the loop " +
  "owns for that one capture."

const REUSED_PATH_REFUSAL =
  "the loop allocated a capture path it had already written once in this run. A reused path is the " +
  "exact mechanism G2 exists to prevent."


export interface CaptureRecord {
  readonly step: number
  readonly label: string
  readonly scope: CaptureScope
  readonly path: string
  readonly accepted: boolean
  readonly reason?: string
  readonly exitCode?: number
  readonly mtimeMs?: number
  readonly size?: number
  readonly digest?: string
}

export interface UsageSample {
  readonly step: number
  readonly call: AskKind
  readonly purpose: ComputerLoop.Phase
  readonly promptTokens?: number
  readonly estimated: number
  readonly withImage: boolean
  readonly failed?: string
}

export interface VerdictRecord {
  readonly step: number
  readonly kind: ComputerEvidence.Attribution["kind"]
  readonly detail: string
}

export interface CheckpointScore {
  readonly id: string
  readonly question: string
  readonly satisfied: boolean
  readonly satisfiedAtStep?: number
}

export interface CheckpointVerificationRecord extends CheckpointVerifyRequest {
  readonly result: CheckpointVerifyOutcome["result"]
  readonly evidence: string
}

export interface Calibration {
  readonly asked: boolean
  readonly answer?: "yes" | "no"
  readonly readable: boolean
  readonly passed: boolean
}

export interface Totals {
  readonly calls: number
  readonly measuredCalls: number
  readonly reported: number
  readonly estimated: number
  readonly counted: number
  readonly fromWire: boolean
}

export interface RunReport {
  readonly outcome: ComputerLoop.Outcome
  readonly steps: number
  readonly ledger: ComputerLedger.Ledger
  readonly verdicts: ReadonlyArray<VerdictRecord>
  readonly checkpoints: ReadonlyArray<CheckpointScore>
  readonly checkpointsSatisfied: number
  readonly checkpointVerifications: ReadonlyArray<CheckpointVerificationRecord>
  readonly calibration: Calibration
  readonly usage: ReadonlyArray<UsageSample>
  readonly promptTokens: Totals
  readonly captures: ReadonlyArray<CaptureRecord>
  readonly captureFailures: number
  readonly acted: number
  readonly commands: number
  readonly finalState: ComputerLoop.State
}


export const extensionOf = (screenshotPath: string): string => {
  const dot = screenshotPath.lastIndexOf(".")
  const slash = Math.max(screenshotPath.lastIndexOf("/"), screenshotPath.lastIndexOf("\\"))
  if (dot <= slash + 1) return "png"
  const extension = screenshotPath.slice(dot + 1).trim()
  return /^[A-Za-z0-9]+$/.test(extension) ? extension.toLowerCase() : "png"
}

export const capturePath = (input: {
  readonly captureDir: string
  readonly runId: string
  readonly step: number
  readonly seq: number
  readonly label: string
  readonly extension: string
}): string => {
  const dir = input.captureDir.replace(/[/\\]+$/, "")
  return `${dir}/${input.runId}-s${input.step}-c${input.seq}-${input.label}.${input.extension}`
}


interface Taken {
  readonly capture: ComputerEvidence.Capture
  readonly image?: ComputerPrompt.Image
}

export function run(spec: ComputerLoop.TaskSpec, deps: Deps): Effect.Effect<RunReport> {
  return Effect.gen(function* () {
    const now = deps.now ?? (() => Date.now())
    const sleep = deps.sleep ?? ((ms: number) => Effect.sleep(Duration.millis(ms)))
    const settleDelayMs = deps.settleDelayMs ?? DEFAULT_SETTLE_DELAY_MS
    const tolerance = deps.freshnessToleranceMs ?? FRESHNESS_TOLERANCE_MS
    const maxCommands = deps.maxCommands ?? (spec.budget.maxSteps + 2) * COMMANDS_PER_STEP_CEILING
    const extension = extensionOf(spec.actionOptions.screenshotPath)

    const captures: CaptureRecord[] = []
    const usage: UsageSample[] = []
    const verdicts: VerdictRecord[] = []
    const satisfiedAt = new Map<string, number>()
    const checkpointVerifications: CheckpointVerificationRecord[] = []
    const usedPaths = new Set<string>()
    let seq = 0
    let acted = 0
    let calibrationAsked = false

    const freshCapture = (input: {
      readonly step: number
      readonly scope: CaptureScope
      readonly label: string
      readonly region?: ComputerActions.Region
      readonly wantsImage: boolean
    }): Effect.Effect<Taken> =>
      Effect.gen(function* () {
        seq += 1
        const path =
          deps.capturePathFor?.({ step: input.step, seq, label: input.label, extension }) ??
          capturePath({
            captureDir: deps.captureDir,
            runId: deps.runId,
            step: input.step,
            seq,
            label: input.label,
            extension,
          })
        const reject = (reason: string, outcome?: CaptureOutcome): Taken => {
          captures.push({
            step: input.step,
            label: input.label,
            scope: input.scope,
            path,
            accepted: false,
            reason,
            ...(outcome === undefined ? {} : { exitCode: outcome.exitCode }),
            ...(outcome?.file === undefined
              ? {}
              : { mtimeMs: outcome.file.mtimeMs, size: outcome.file.size, digest: outcome.file.digest }),
          })
          return { capture: ComputerEvidence.captureFailed(reason) }
        }

        if (path === spec.actionOptions.screenshotPath) return reject(SHARED_PATH_REFUSAL)
        if (usedPaths.has(path)) return reject(REUSED_PATH_REFUSAL)
        usedPaths.add(path)

        const built = ComputerActions.build(
          { kind: "screenshot", ...(input.region === undefined ? {} : { region: input.region }) },
          { ...spec.actionOptions, screenshotPath: path },
        )
        if (!built.ok) return reject(`the capture command could not be built: ${built.reason}`)

        const startedAt = now()
        const outcome = yield* deps.capture({
          path,
          scope: input.scope,
          label: input.label,
          ...(input.region === undefined ? {} : { region: input.region }),
          argv: built.argv,
          env: built.env,
          wantsImage: input.wantsImage,
        })

        if (outcome.exitCode !== 0) {
          const stderr =
            outcome.stderr === undefined || outcome.stderr.trim() === "" ? "" : `: ${outcome.stderr.trim()}`
          return reject(`the capture command exited ${outcome.exitCode}${stderr}`, outcome)
        }
        if (outcome.file === undefined)
          return reject(`the capture command exited 0 but wrote no file at ${displayPath(path)}`, outcome)
        if (!(outcome.file.size > 0))
          return reject(`the capture at ${displayPath(path)} is empty (${outcome.file.size} bytes)`, outcome)
        if (outcome.file.mtimeMs < startedAt - tolerance) {
          return reject(
            `the file at ${displayPath(path)} is STALE: last modified ${startedAt - outcome.file.mtimeMs}ms before the ` +
              `capture command started, so it was written by something other than this capture`,
            outcome,
          )
        }

        captures.push({
          step: input.step,
          label: input.label,
          scope: input.scope,
          path,
          accepted: true,
          exitCode: outcome.exitCode,
          mtimeMs: outcome.file.mtimeMs,
          size: outcome.file.size,
          digest: outcome.file.digest,
        })
        return {
          capture: ComputerEvidence.captured(outcome.file.digest),
          ...(outcome.file.image === undefined ? {} : { image: outcome.file.image }),
        }
      })

    const performAct = (
      command: Extract<ComputerLoop.Command, { kind: "act" }>,
      state: ComputerLoop.State,
    ): Effect.Effect<ComputerLoop.Event> =>
      Effect.gen(function* () {
        const step = state.step
        const region = command.watch
        const scope: CaptureScope = region === undefined ? "frame" : "watch"
        const watchAt = (label: string, wantsImage = false) =>
          freshCapture({ step, scope, label, ...(region === undefined ? {} : { region }), wantsImage })

        const frameIdleA = yield* freshCapture({ step, scope: "frame", label: "frame-idle-a", wantsImage: false })
        const frameIdleB = yield* freshCapture({ step, scope: "frame", label: "frame-idle-b", wantsImage: false })
        const watchIdleA = yield* watchAt("watch-idle-a")
        const watchIdleB = yield* watchAt("watch-idle-b")

        const frameIdlePair = [frameIdleA.capture, frameIdleB.capture] as const
        const watchIdlePair = [watchIdleA.capture, watchIdleB.capture] as const

        if (!watchIdleA.capture.ok || !watchIdleB.capture.ok) {
          return {
            kind: "acted",
            evidence: {
              kind: command.action.kind,
              watchIdlePair,
              watchAfter: ComputerEvidence.captureFailed(NOT_TAKEN),
              frameIdlePair,
              frameAfter: ComputerEvidence.captureFailed(NOT_TAKEN),
            },
          }
        }

        const outcome = yield* deps.act({
          action: command.action,
          argv: command.execution.argv,
          env: command.execution.env,
        })
        if (!outcome.ok) return { kind: "act-failed", reason: outcome.reason }
        acted += 1

        const watchAfter = yield* watchAt("watch-after")
        const frameAfter = yield* freshCapture({ step, scope: "frame", label: "frame-after", wantsImage: true })

        const before = watchIdleB.capture.ok ? watchIdleB.capture.digest : undefined
        let watchSettled: ComputerEvidence.Capture | undefined
        if (watchAfter.capture.ok && before !== undefined && watchAfter.capture.digest === before) {
          yield* sleep(settleDelayMs)
          watchSettled = (yield* watchAt("watch-settled")).capture
        }

        return {
          kind: "acted",
          evidence: {
            kind: command.action.kind,
            watchIdlePair,
            watchAfter: watchAfter.capture,
            frameIdlePair,
            frameAfter: frameAfter.capture,
            ...(watchSettled === undefined ? {} : { watchSettled }),
          },
          ...(frameAfter.image === undefined ? {} : { image: frameAfter.image }),
        }
      })

    const perform = (command: ComputerLoop.Command, state: ComputerLoop.State): Effect.Effect<ComputerLoop.Event> =>
      Effect.gen(function* () {
        switch (command.kind) {
          case "capture": {
            const taken = yield* freshCapture({
              step: state.step,
              scope: command.scope,
              label: command.purpose,
              ...(command.region === undefined ? {} : { region: command.region }),
              wantsImage: true,
            })
            return {
              kind: "captured",
              capture: taken.capture,
              ...(taken.image === undefined ? {} : { image: taken.image }),
            }
          }
          case "ask-planner":
          case "ask-grounder":
          case "ask-preaction-critic":
          case "ask-adjudicator": {
            const kind: AskKind =
              command.kind === "ask-planner"
                ? "planner"
                : command.kind === "ask-grounder"
                  ? "grounder"
                  : command.kind === "ask-preaction-critic"
                    ? "preaction-critic"
                    : "adjudicator"
            if (state.phase === "calibrate-adjudicate") calibrationAsked = true
            const answer = yield* deps.ask({ kind, prompt: command.prompt })
            usage.push({
              step: state.step,
              call: kind,
              purpose: state.phase,
              estimated: state.lastPromptEstimate,
              withImage: command.prompt.image !== undefined,
              ...(answer.ok && answer.promptTokens !== undefined ? { promptTokens: answer.promptTokens } : {}),
              ...(answer.ok ? {} : { failed: answer.reason }),
            })
            const text = answer.ok ? answer.text : ""
            const promptTokens = answer.ok ? answer.promptTokens : undefined
            const tokens = promptTokens === undefined ? {} : { promptTokens }
            return kind === "planner"
              ? { kind: "planner-replied", text, ...tokens }
              : kind === "grounder"
                ? { kind: "grounder-replied", text, ...tokens }
                : kind === "preaction-critic"
                  ? { kind: "preaction-critiqued", text, ...tokens }
                : { kind: "adjudicated", text, ...tokens }
          }
          case "verify-checkpoint": {
            const request: CheckpointVerifyRequest = {
              verifierID: command.verifierID,
              checkpoint: command.checkpoint,
              step: state.step,
            }
            const outcome: CheckpointVerifyOutcome =
              deps.verifyCheckpoint === undefined
                ? {
                    result: "unavailable",
                    evidence: `no resolver is installed for ${command.verifierID}`,
                  }
                : yield* deps.verifyCheckpoint(request)
            checkpointVerifications.push({ ...request, ...outcome })
            return { kind: "checkpoint-verified", ...outcome }
          }
          case "act":
            return yield* performAct(command, state)
          case "finish":
            return { kind: "act-failed", reason: "the driver was asked to perform a finish command" }
        }
      })

    let transition = ComputerLoop.start(spec)
    let commands = 1
    let checkpointIndex = transition.state.checkpointIndex
    let capped = false

    while (transition.command.kind !== "finish") {
      if (commands >= maxCommands) {
        capped = true
        break
      }
      const before = transition.state
      const event = yield* perform(transition.command, before)
      transition = ComputerLoop.next(before, event)
      commands += 1

      if (event.kind === "acted") {
        const attribution = transition.state.pending?.attribution
        if (attribution !== undefined) {
          verdicts.push({ step: before.step, kind: attribution.kind, detail: describeAttribution(attribution) })
        } else if (
          transition.state.outcome?.kind === "blocked" &&
          transition.state.outcome.reason === "capture-failed"
        ) {
          verdicts.push({ step: before.step, kind: "capture-failed", detail: transition.state.outcome.detail })
        }
      }
      if (transition.state.checkpointIndex > checkpointIndex) {
        for (let i = checkpointIndex; i < transition.state.checkpointIndex; i += 1) {
          const checkpoint = spec.checkpoints[i]
          if (checkpoint !== undefined && !satisfiedAt.has(checkpoint.id)) satisfiedAt.set(checkpoint.id, before.step)
        }
        checkpointIndex = transition.state.checkpointIndex
      }
    }

    const finalState = transition.state
    const outcome: ComputerLoop.Outcome = capped
      ? {
          kind: "void",
          reason: "protocol",
          detail:
            `the driver issued ${commands} commands without the reducer reaching a terminal state ` +
            `(cap ${maxCommands}). That is a harness fault, so this run is NOT scored.`,
        }
      : (finalState.outcome ?? {
          kind: "void",
          reason: "protocol",
          detail: "the reducer emitted `finish` without an outcome",
        })

    const measuredCalls = usage.filter((sample) => sample.promptTokens !== undefined).length
    const promptTokens: Totals = {
      calls: usage.length,
      measuredCalls,
      reported: usage.reduce((sum, sample) => sum + (sample.promptTokens ?? 0), 0),
      estimated: usage.reduce((sum, sample) => sum + sample.estimated, 0),
      counted: usage.reduce((sum, sample) => sum + (sample.promptTokens ?? sample.estimated), 0),
      fromWire: usage.length > 0 && measuredCalls === usage.length,
    }

    const uncalibrated = outcome.kind === "void" && outcome.reason === "adjudicator-uncalibrated"
    const unreadable = outcome.kind === "void" && outcome.reason === "adjudicator-unreadable"
    const calibration: Calibration = {
      asked: calibrationAsked,
      readable: calibrationAsked && !unreadable,
      passed: calibrationAsked && !uncalibrated && !unreadable,
      ...(uncalibrated ? { answer: "yes" as const } : calibrationAsked && !unreadable ? { answer: "no" as const } : {}),
    }

    return {
      outcome,
      steps: finalState.step,
      ledger: finalState.ledger,
      verdicts,
      checkpoints: spec.checkpoints.map((checkpoint, index) => ({
        id: checkpoint.id,
        question: checkpoint.question,
        satisfied: index < finalState.checkpointIndex,
        ...(satisfiedAt.has(checkpoint.id) ? { satisfiedAtStep: satisfiedAt.get(checkpoint.id)! } : {}),
      })),
      checkpointsSatisfied: finalState.checkpointIndex,
      checkpointVerifications,
      calibration,
      usage,
      promptTokens,
      captures,
      captureFailures: captures.filter((record) => !record.accepted).length,
      acted,
      commands,
      finalState,
    }
  })
}

const describeAttribution = (attribution: ComputerEvidence.Attribution): string => {
  switch (attribution.kind) {
    case "attributed":
      return attribution.late ? "the watch region changed, on the delayed settle capture" : "the watch region changed"
    case "no-visible-effect":
      return attribution.corroboratedByFrame
        ? "the watch region is byte-identical while the rest of the screen moved"
        : "the watch region is byte-identical"
    case "needs-adjudication":
    case "inconclusive":
      return attribution.reason
    case "capture-failed":
      return attribution.failed.map((f) => `${f.capture} (${f.reason})`).join(", ")
  }
}
