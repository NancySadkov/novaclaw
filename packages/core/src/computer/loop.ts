export * as ComputerLoop from "./loop"

import { ComputerActions } from "./actions"
import { ComputerCoordinates } from "./coordinates"
import { ComputerEvidence } from "./evidence"
import { ComputerGroundingConsensus } from "./grounding-consensus"
import { ComputerLedger } from "./ledger"
import { ComputerPrompt } from "./prompt"
import { ComputerProposal } from "./proposal"



export interface Checkpoint {
  readonly id: string
  readonly question: string
  readonly verifier?: { readonly id: string }
}

export interface Budget {
  readonly maxSteps: number
  readonly maxPromptTokens: number
}

export interface TaskSpec {
  readonly goal: string
  readonly checkpoints: ReadonlyArray<Checkpoint>
  readonly budget: Budget
  readonly space: ComputerCoordinates.Space
  readonly viewport: ComputerCoordinates.Viewport
  readonly pointerOffset?: ComputerCoordinates.Point
  readonly actionOptions: ComputerActions.Options
  readonly noProgressLimit?: number
}

export const DEFAULT_NO_PROGRESS_LIMIT = 4



export const REPAIRS_PER_STEP = 1

export const REPEAT_ESCALATIONS = 1


export type BlockedReason =
  | "budget"
  /**
   * **G13.** Two consecutive actions on DIFFERENT targets left their watch regions byte-identical.
   *
   * 🔴 **This used to be called `pointer-not-reaching-target` and that name was a DIAGNOSIS, which is
   * the one thing this stop must not assert.** The signature has (at least) two causes and the
   * measurement cannot tell them apart: the pointer is not reaching the target (capture/grab —
   * DOSBox's `autolock`), or the pointer reaches it fine and the CONTROLS are not responding
   * visibly. The 2026-08-07 acceptance run is the counter-example that forced the rename —
   * `autolock=false` in that substrate and two of its steps were `attributed`, so the pointer
   * demonstrably reached targets, while the old detail sent the reader to check the emulator.
   * The name now states what was measured; {@link settle} carries the differential.
   */
  | "repeated-no-visible-effect"
  /** The planner will not stop proposing an action G6 has refused — see {@link REPEAT_ESCALATIONS}. */
  | "stuck-on-refused-action"
  | "no-progress"
  | "cannot-see"
  | "capture-failed"
  | "checkpoint-verifier-unavailable"
  | "done-unverifiable"

export type VoidReason =
  | "adjudicator-uncalibrated"
  /** The calibration reply could not be read at all, so the channel was never calibrated. */
  | "adjudicator-unreadable"
  /** A harness bug: an event arrived in a phase that cannot consume it. Never score such a run. */
  | "protocol"

export type Outcome =
  | { readonly kind: "done"; readonly detail: string; readonly checkpointsSatisfied: number }
  | { readonly kind: "blocked"; readonly reason: BlockedReason; readonly detail: string }
  | { readonly kind: "void"; readonly reason: VoidReason; readonly detail: string }


export type CapturePurpose = "calibrate" | "observe" | "preaction"

export type Command =
  | {
      readonly kind: "capture"
      readonly scope: "frame" | "watch"
      readonly purpose: CapturePurpose
      readonly region?: ComputerActions.Region
    }
  | { readonly kind: "ask-planner"; readonly prompt: ComputerPrompt.Prompt }
  | { readonly kind: "ask-grounder"; readonly prompt: ComputerPrompt.Prompt }
  | { readonly kind: "ask-preaction-critic"; readonly prompt: ComputerPrompt.Prompt }
  | { readonly kind: "ask-adjudicator"; readonly prompt: ComputerPrompt.Prompt }
  | {
      readonly kind: "verify-checkpoint"
      readonly verifierID: string
      readonly checkpoint: Checkpoint
    }
  | {
      readonly kind: "act"
      readonly action: ComputerActions.Action
      readonly execution: {
        readonly kind: "argv"
        readonly argv: ReadonlyArray<ReadonlyArray<string>>
        readonly env: Readonly<Record<string, string>>
      }
      readonly watch?: ComputerActions.Region
    }
  | { readonly kind: "finish"; readonly outcome: Outcome }

export type Event =
  | { readonly kind: "start" }
  | {
      readonly kind: "captured"
      readonly capture: ComputerEvidence.Capture
      readonly image?: ComputerPrompt.Image
    }
  | { readonly kind: "planner-replied"; readonly text: string; readonly promptTokens?: number }
  | { readonly kind: "grounder-replied"; readonly text: string; readonly promptTokens?: number }
  | { readonly kind: "preaction-critiqued"; readonly text: string; readonly promptTokens?: number }
  | { readonly kind: "adjudicated"; readonly text: string; readonly promptTokens?: number }
  | {
      readonly kind: "checkpoint-verified"
      readonly result: "pass" | "fail" | "unavailable"
      readonly evidence: string
    }
  | { readonly kind: "acted"; readonly evidence: ComputerEvidence.Input; readonly image?: ComputerPrompt.Image }
  | { readonly kind: "act-failed"; readonly reason: string }


export type Phase =
  | "start"
  | "calibrate-capture"
  | "calibrate-adjudicate"
  | "observe"
  | "propose"
  | "ground"
  | "preaction-capture"
  | "preaction-critique"
  | "act"
  | "adjudicate-step"
  | "lookahead-checkpoint"
  | "confirm-checkpoint"
  | "verify-checkpoint"
  | "adjudicate-claim"
  | "terminal"

interface Pending {
  readonly observation: string
  readonly summary: string
  readonly expect: string
  readonly signature: string
  readonly kind?: ComputerActions.Action["kind"]
  readonly attribution?: ComputerEvidence.Attribution
}

export interface State {
  readonly spec: TaskSpec
  readonly phase: Phase
  readonly step: number
  readonly promptTokens: number
  readonly ledger: ComputerLedger.Ledger
  readonly checkpointIndex: number
  readonly image?: ComputerPrompt.Image
  readonly pending?: Pending
  readonly groundingDraft?: ComputerProposal.ProposalDraft
  readonly groundingReplies: number
  readonly groundingPoints: ReadonlyArray<ComputerProposal.PointDraft>
  readonly groundingIssues: ReadonlyArray<string>
  readonly preparedAction?: Extract<Command, { readonly kind: "act" }>
  readonly preactionTarget?: {
    readonly label: string
    readonly point: ComputerProposal.PointDraft
    readonly crop: { readonly width: number; readonly height: number; readonly x: number; readonly y: number }
  }
  readonly repairs: number
  readonly consecutiveAbstains: number
  readonly consecutiveNoEffect: number
  readonly lastNoEffect?: string
  readonly repeatEpisode: number
  readonly attributedSteps: number
  readonly noProgress: number
  readonly lastPromptEstimate: number
  readonly confirming?: Measured
  readonly awarding?: number
  readonly verification?:
    | { readonly kind: "step"; readonly measured: Measured; readonly awarding: number }
    | { readonly kind: "claim" }
  readonly outcome?: Outcome
}

interface Measured {
  readonly verdict: string
  readonly consecutiveNoEffect: number
  readonly lastNoEffect?: string
  readonly attributed: boolean
}

export const initial = (spec: TaskSpec): State => ({
  spec,
  phase: "start",
  step: 0,
  promptTokens: 0,
  ledger: ComputerLedger.empty,
  checkpointIndex: 0,
  groundingReplies: 0,
  groundingPoints: [],
  groundingIssues: [],
  repairs: 0,
  consecutiveAbstains: 0,
  consecutiveNoEffect: 0,
  repeatEpisode: 0,
  attributedSteps: 0,
  noProgress: 0,
  lastPromptEstimate: 0,
})

export interface Transition {
  readonly state: State
  readonly command: Command
}


const terminalCheckpoint = (spec: TaskSpec): Checkpoint | undefined => spec.checkpoints[spec.checkpoints.length - 1]

const finish = (state: State, outcome: Outcome): Transition => ({
  state: { ...state, phase: "terminal", outcome },
  command: { kind: "finish", outcome },
})

const blocked = (state: State, reason: BlockedReason, detail: string): Transition =>
  finish(state, { kind: "blocked", reason, detail })

const voided = (state: State, reason: VoidReason, detail: string): Transition =>
  finish(state, { kind: "void", reason, detail })

const checkpointColumn = (state: State, unconfirmed: boolean, lookahead: boolean): string =>
  `${state.checkpointIndex}/${state.spec.checkpoints.length}${unconfirmed ? "?" : lookahead ? "^" : ""}`

const record = (
  state: State,
  fields: { readonly verdict: string; readonly unconfirmed?: boolean; readonly lookahead?: boolean },
): State => ({
  ...state,
  ledger: ComputerLedger.append(state.ledger, {
    n: state.step,
    observation: state.pending?.observation ?? ComputerLedger.ABSENT,
    action: state.pending?.summary ?? ComputerLedger.ABSENT,
    expect: state.pending?.expect ?? ComputerLedger.ABSENT,
    verdict: fields.verdict,
    checkpoint: checkpointColumn(state, fields.unconfirmed === true, fields.lookahead === true),
  }),
})

const ask = (
  state: State,
  prompt: ComputerPrompt.Prompt,
  kind: "ask-planner" | "ask-grounder" | "ask-preaction-critic" | "ask-adjudicator",
): Transition => {
  if (state.promptTokens >= state.spec.budget.maxPromptTokens) {
    return blocked(
      state,
      "budget",
      `prompt-token budget spent: ${state.promptTokens} of ${state.spec.budget.maxPromptTokens} after ${state.step} step(s)`,
    )
  }
  const estimate = ComputerPrompt.estimateTokens(prompt)
  const command: Command = { kind, prompt }
  return { state: { ...state, lastPromptEstimate: estimate }, command }
}

const spend = (state: State, reported: number | undefined): State => ({
  ...state,
  promptTokens: state.promptTokens + (reported ?? state.lastPromptEstimate),
})


export const g13Detail = (attributedSteps: number): string =>
  "two consecutive actions on DIFFERENT targets left their watch regions byte-identical: the " +
  "commands ran and the screen did not move where they aimed. That measurement has two causes and " +
  "does not distinguish them. (a) The pointer is not reaching the target — a pointer capture or " +
  "grab, of which DOSBox's `autolock` is the known instance (it switches to relative motion after " +
  "the first click, so the host pointer moves correctly while the application's cursor does not " +
  "follow). (b) The pointer reaches the target and the CONTROLS do not respond visibly — an " +
  "already-selected or inert control, a modal that ignores the click, or an effect that renders " +
  "outside the watch region. " +
  (attributedSteps === 0
    ? "No step in this run has ever measured `attributed`, so nothing here has shown the pointer " +
      "reaching anything: (a) is the first thing to check."
    : `${attributedSteps} earlier step(s) in this run measured \`attributed\`, so the pointer HAS ` +
      "reached a target here and a substrate-wide capture is unlikely — though not excluded, since " +
      "`autolock` captures on the first click. Weigh (b) first: look at what was clicked.") +
  " Do not adjust coordinates."

const settle = (state: State): Transition => {
  if (state.checkpointIndex >= state.spec.checkpoints.length && state.spec.checkpoints.length > 0) {
    return finish(state, {
      kind: "done",
      detail: `the terminal checkpoint (${terminalCheckpoint(state.spec)?.id}) was adjudicated affirmatively on a harness-captured frame`,
      checkpointsSatisfied: state.checkpointIndex,
    })
  }
  if (state.promptTokens >= state.spec.budget.maxPromptTokens) {
    return blocked(
      state,
      "budget",
      `prompt-token budget spent: ${state.promptTokens} of ${state.spec.budget.maxPromptTokens} after ${state.step} step(s)`,
    )
  }
  if (state.consecutiveNoEffect >= 2) {
    return blocked(state, "repeated-no-visible-effect", g13Detail(state.attributedSteps))
  }
  if (state.consecutiveAbstains >= 2) {
    return blocked(state, "cannot-see", "the planner abstained twice in a row — it cannot see the target")
  }
  const limit = state.spec.noProgressLimit ?? DEFAULT_NO_PROGRESS_LIMIT
  if (state.noProgress >= limit) {
    return blocked(
      state,
      "no-progress",
      `${state.noProgress} consecutive steps advanced no checkpoint and produced no attributed change`,
    )
  }
  return beginStep(state)
}

const beginStep = (state: State): Transition => {
  const step = state.step + 1
  if (step > state.spec.budget.maxSteps) {
    return blocked(
      state,
      "budget",
      `step budget spent: ${state.spec.budget.maxSteps} step(s) at ${state.promptTokens} prompt tokens`,
    )
  }
  return {
    state: {
      ...state,
      phase: "observe",
      step,
      repairs: 0,
      pending: undefined,
      groundingDraft: undefined,
      groundingReplies: 0,
      groundingPoints: [],
      groundingIssues: [],
      preparedAction: undefined,
      preactionTarget: undefined,
    },
    command: { kind: "capture", scope: "frame", purpose: "observe" },
  }
}


type Refusal = { readonly ok: false; readonly reason: string }
type BuiltAction = {
  readonly ok: true
  readonly action: ComputerActions.Action
  readonly execution: { readonly kind: "argv"; readonly built: ComputerActions.Valid }
  readonly watch?: ComputerActions.Region
  readonly watchCrop?: {
    readonly width: number
    readonly height: number
    readonly x: number
    readonly y: number
  }
}

const describeConversion = (error: ComputerCoordinates.ConversionError, what: string): string => {
  switch (error.kind) {
    case "not-finite":
      return `${what}: ${error.axis} is not a finite number`
    case "viewport-invalid":
      return `${what}: the viewport is invalid (${error.viewport.width}×${error.viewport.height})`
    case "out-of-range":
      return (
        `${what}: ${error.axis}=${error.value} is outside the declared 0–${error.max} range` +
        (error.alsoValidAs.length === 0 ? "" : ` (it would be in range as ${error.alsoValidAs.join(" or ")})`)
      )
  }
}

const toPixelPoint = (
  point: ComputerProposal.PointDraft,
  spec: TaskSpec,
  what: string,
): { readonly ok: true; readonly point: ComputerCoordinates.Point } | Refusal => {
  const converted = ComputerCoordinates.toPixels(point, spec.space, spec.viewport)
  if (!converted.ok) return { ok: false, reason: describeConversion(converted.error, what) }
  return { ok: true, point: converted.point }
}

export const watchAround = (
  point: ComputerCoordinates.Point,
  viewport: ComputerCoordinates.Viewport,
): ComputerActions.Region => {
  const width = Math.max(1, Math.min(viewport.width, Math.round(viewport.width * 0.064)))
  const height = Math.max(1, Math.min(viewport.height, Math.round(viewport.height * 0.064)))
  return {
    x: Math.max(0, Math.min(viewport.width - width, Math.round(point.x - width / 2))),
    y: Math.max(0, Math.min(viewport.height - height, Math.round(point.y - height / 2))),
    width,
    height,
  }
}

const BUTTONS: ReadonlyArray<ComputerActions.Button> = ["left", "middle", "right"]

const buildAction = (
  draft: ComputerProposal.ProposalDraft,
  spec: TaskSpec,
  grounded?: ComputerProposal.PointDraft,
): BuiltAction | Refusal => {
  const source = draft.action
  if (source == null) return { ok: false, reason: "no action" }
  const kind = typeof source.kind === "string" ? source.kind.trim() : ""
  if (!ComputerProposal.isActionKind(kind)) return { ok: false, reason: `not an action kind: ${kind || "(absent)"}` }
  if (ComputerProposal.isPointerKind(kind) && grounded === undefined)
    return { ok: false, reason: `${kind} needs a point from the blind grounder` }

  let point: ComputerCoordinates.Point | undefined
  let watchPoint: ComputerCoordinates.Point | undefined
  if (grounded !== undefined) {
    const converted = toPixelPoint(grounded, spec, "grounded point")
    if (!converted.ok) return converted
    watchPoint = converted.point
    const offset = spec.pointerOffset
    point =
      offset === undefined ? converted.point : { x: converted.point.x + offset.x, y: converted.point.y + offset.y }
  }

  let action: ComputerActions.Action
  switch (kind) {
    case "move":
      if (point === undefined) return { ok: false, reason: "move needs a point" }
      action = { kind: "move", point }
      break
    case "click": {
      const raw = (source.button ?? "left").trim().toLowerCase()
      const button = BUTTONS.find((b) => b === raw)
      if (button === undefined) return { ok: false, reason: `not a button: ${source.button}` }
      action = point === undefined ? { kind: "click", button } : { kind: "click", button, point }
      break
    }
    case "double_click":
      action = point === undefined ? { kind: "double_click" } : { kind: "double_click", point }
      break
    case "type":
      if (source.text == null) return { ok: false, reason: "type needs text" }
      action = { kind: "type", text: source.text }
      break
    case "type_submit":
      if (source.text == null) return { ok: false, reason: "type_submit needs text" }
      action = { kind: "type_submit", text: source.text }
      break
    case "key":
      if (source.keys == null) return { ok: false, reason: "key needs keys" }
      action = { kind: "key", keys: source.keys }
      break
    case "scroll": {
      const direction = (source.direction ?? "").trim().toLowerCase()
      if (direction !== "up" && direction !== "down" && direction !== "left" && direction !== "right")
        return { ok: false, reason: `not a scroll direction: ${source.direction}` }
      if (source.amount == null) return { ok: false, reason: "scroll needs an amount" }
      action = { kind: "scroll", direction, amount: source.amount }
      break
    }
  }

  const built = ComputerActions.build(action, spec.actionOptions)
  if (!built.ok) return { ok: false, reason: built.reason }

  const execution = { kind: "argv", built } as const
  if (watchPoint === undefined) return { ok: true, action, execution }
  const watch = watchAround(watchPoint, spec.viewport)
  return {
    ok: true,
    action,
    execution,
    watch,
    watchCrop: { width: watch.width, height: watch.height, x: watchPoint.x - watch.x, y: watchPoint.y - watch.y },
  }
}


const ARTICLE = /(^|[^a-z])(the|an)([^a-z]|$)/

export const groundingLabelRefusal = (label: string): string | undefined => {
  const trimmed = label.trim()
  const issue = ComputerPrompt.grounderLabelIssue(trimmed)
  if (issue === undefined) return undefined
  if (trimmed === "") return issue
  const words = trimmed.split(/\s+/).filter((word) => word !== "")
  const positional = words.filter((word) => ComputerPrompt.grounderLabelIssue(word) !== undefined).length
  const readsAsClause = ARTICLE.test(trimmed.toLowerCase()) || (words.length > 3 && positional > 1)
  return readsAsClause ? issue : undefined
}


export const REPEAT_REFUSAL_NOTE =
  "The harness REFUSED to execute that action: it is byte-identical to the previous one, which " +
  "left the watched region unchanged. Repeating it cannot produce a different result. " +
  "Re-ground from the current screen, or try a different target.\n\nRe-emit the WHOLE proposal, corrected."

export const repeatEscalationNote = (input: { readonly action: string; readonly steps: number }): string =>
  [
    `You have now proposed ${input.action} in ${input.steps} consecutive steps and the harness has ` +
      "refused it every time. Before the first refusal it EXECUTED that action and MEASURED the " +
      "region you asked it to watch: the pixels did not change. That is not an opinion about your " +
      "aim — the command ran, and the screen did not move.",
    "",
    "Two things would produce that measurement and this log cannot tell them apart: the control you " +
      "are aiming at is not the control you believe it is, or it is already in the state you want. " +
      "Either way that action is spent for this screen and the harness will not run it again.",
    "",
    "Answer with exactly ONE of these two, and nothing else:",
    `  1. an ACT proposal whose action differs from ${input.action} — a different target, or a ` +
      "different KIND of action (key and type are actions too; the pointer is not the only channel).",
    '  2. ABSTAIN — {"abstain": true, "reason": "…"} — if you cannot justify any other action from ' +
      "this screen. Abstaining is a legal, correct answer, and it is the right one when the only " +
      "move you can see has already been measured as doing nothing. It is not a failure and it is " +
      "not giving up on the goal.",
    "",
    "Re-emit the WHOLE proposal, corrected.",
  ].join("\n")

const stuckDetail = (action: string, steps: number): string =>
  `the planner proposed ${action} in ${steps} consecutive steps after the harness had measured that ` +
  "exact action as leaving its own watched region unchanged, and it re-emitted it once more after the " +
  "escalated refusal that names the measurement and offers `abstain` as the alternative. Each of " +
  "those steps drew two independent samples, so re-asking is not a repair — the planner has one " +
  "hypothesis and no way to generate a second. ⚠️ This is NOT a grounding failure for the harness to " +
  "correct: no coordinate is inferred from a verdict here, by construction. The next lever is the " +
  "task's own instructions or a different actuation channel, and both are outside this loop."

const reprompt = (
  state: State,
  note: string,
  verdict: string,
  pending?: Pending,
  repeat?: { readonly action: string },
): Transition => {
  if (state.repairs >= REPAIRS_PER_STEP) {
    const episode = repeat === undefined ? 0 : state.repeatEpisode + 1
    const settled = record({ ...state, pending }, { verdict })
    const spent: State = { ...settled, noProgress: settled.noProgress + 1, pending: undefined, repeatEpisode: episode }
    if (repeat !== undefined && state.repeatEpisode >= REPEAT_ESCALATIONS) {
      return blocked(spent, "stuck-on-refused-action", stuckDetail(repeat.action, episode))
    }
    return settle(spent)
  }
  return ask(
    {
      ...state,
      phase: "propose",
      repairs: state.repairs + 1,
      groundingDraft: undefined,
      groundingReplies: 0,
      groundingPoints: [],
      groundingIssues: [],
    },
    ComputerPrompt.planner({
      goal: state.spec.goal,
      ledger: state.ledger,
      image: state.image,
      note,
    }),
    "ask-planner",
  )
}

const scheduleAction = (
  state: State,
  draft: ComputerProposal.ProposalDraft,
  described: Pending,
  grounded?: ComputerProposal.PointDraft,
): Transition => {
  const build = buildAction(draft, state.spec, grounded)
  if (!build.ok) {
    return reprompt(
      state,
      `The harness REFUSED to execute your action: ${build.reason}\n\nRe-emit the WHOLE proposal, corrected.`,
      `refused: ${build.reason}`,
      described,
    )
  }
  const signature = JSON.stringify(build.execution.built.argv)
  if (state.lastNoEffect !== undefined && state.lastNoEffect === signature) {
    const note =
      state.repeatEpisode === 0
        ? REPEAT_REFUSAL_NOTE
        : repeatEscalationNote({ action: described.summary, steps: state.repeatEpisode + 1 })
    return reprompt(state, note, "refused: repeat", described, { action: described.summary })
  }
  const command: Extract<Command, { kind: "act" }> = {
    kind: "act",
    action: build.action,
    execution: { kind: "argv", argv: build.execution.built.argv, env: build.execution.built.env },
    ...(build.watch === undefined ? {} : { watch: build.watch }),
  }
  const acting: State = {
    ...state,
    phase: "act",
    consecutiveAbstains: 0,
    repeatEpisode: 0,
    groundingDraft: undefined,
    pending: { ...described, signature, kind: build.action.kind },
  }
  const actionPoint = "point" in build.action ? build.action.point : undefined
  if (
    grounded !== undefined &&
    build.watch !== undefined &&
    build.watchCrop !== undefined &&
    actionPoint !== undefined
  ) {
    return {
      state: {
        ...acting,
        phase: "preaction-capture",
        preparedAction: command,
        preactionTarget: {
          label: draft.action?.target?.trim() ?? "",
          point: grounded,
          crop: build.watchCrop,
        },
      },
      command: {
        kind: "capture",
        scope: "watch",
        purpose: "preaction",
        ...(build.watch === undefined ? {} : { region: build.watch }),
      },
    }
  }
  return { state: acting, command }
}


const unexpected = (state: State, event: Event): Transition =>
  voided(state, "protocol", `a ${event.kind} event arrived in phase ${state.phase}`)

const settleMeasured = (state: State, measured: Measured, advance: number, unconfirmed = false): Transition => {
  const advanced = advance > 0
  const advancedState: State = {
    ...state,
    checkpointIndex: state.checkpointIndex + advance,
    consecutiveNoEffect: measured.consecutiveNoEffect,
    lastNoEffect: measured.lastNoEffect,
    attributedSteps: state.attributedSteps + (measured.attributed ? 1 : 0),
    noProgress: advanced || measured.attributed ? 0 : state.noProgress + 1,
    confirming: undefined,
    awarding: undefined,
    verification: undefined,
  }
  const logged = record(advancedState, { verdict: measured.verdict, unconfirmed, lookahead: advance > 1 })
  return settle({ ...logged, pending: undefined })
}

const confirmClaim = (state: State): Transition => {
  const done: State = { ...state, checkpointIndex: state.spec.checkpoints.length, verification: undefined }
  return settle(record(done, { verdict: "claim confirmed" }))
}

const verifyOrContinue = (
  state: State,
  checkpoint: Checkpoint,
  verification: NonNullable<State["verification"]>,
  otherwise: Transition,
): Transition => {
  if (checkpoint.verifier === undefined) return otherwise
  return {
    state: { ...state, phase: "verify-checkpoint", verification },
    command: { kind: "verify-checkpoint", verifierID: checkpoint.verifier.id, checkpoint },
  }
}

export function next(state: State, event: Event): Transition {
  if (state.phase === "terminal") {
    return {
      state,
      command: {
        kind: "finish",
        outcome: state.outcome ?? { kind: "void", reason: "protocol", detail: "already terminal" },
      },
    }
  }

  switch (state.phase) {
    case "start": {
      if (event.kind !== "start") return unexpected(state, event)
      if (state.spec.checkpoints.length === 0) {
        return blocked(
          state,
          "done-unverifiable",
          "the task supplied no checkpoints, so there is no terminal condition a harness-invoked " +
            "adjudication could confirm. `Done` is unreachable by construction — this is not a failure " +
            "of the run, it is a failure of the task spec.",
        )
      }
      return {
        state: { ...state, phase: "calibrate-capture" },
        command: { kind: "capture", scope: "frame", purpose: "calibrate" },
      }
    }

    case "calibrate-capture": {
      if (event.kind !== "captured") return unexpected(state, event)
      if (!event.capture.ok)
        return blocked(state, "capture-failed", `the start frame was not captured: ${event.capture.reason}`)
      const withImage: State = { ...state, phase: "calibrate-adjudicate", image: event.image }
      return ask(
        withImage,
        ComputerPrompt.adjudicator({ checkpoint: terminalCheckpoint(state.spec), image: event.image }),
        "ask-adjudicator",
      )
    }

    case "calibrate-adjudicate": {
      if (event.kind !== "adjudicated") return unexpected(state, event)
      const spent = spend(state, event.promptTokens)
      const parsed = ComputerPrompt.parseAdjudication(event.text)
      if (!parsed.ok) {
        return voided(
          spent,
          "adjudicator-unreadable",
          `the calibration reply could not be read (${parsed.issue}), so the channel every verdict depends on was never calibrated`,
        )
      }
      if (parsed.reply.checkpoint === "yes") {
        return voided(
          spent,
          "adjudicator-uncalibrated",
          `the adjudicator answered YES to the terminal checkpoint (${terminalCheckpoint(state.spec)?.id}) on the START frame, where the answer is known to be no`,
        )
      }
      return beginStep(spent)
    }

    case "observe": {
      if (event.kind !== "captured") return unexpected(state, event)
      if (!event.capture.ok)
        return blocked(state, "capture-failed", `the observe frame was not captured: ${event.capture.reason}`)
      const observed: State = { ...state, phase: "propose", image: event.image }
      return ask(
        observed,
        ComputerPrompt.planner({
          goal: state.spec.goal,
          ledger: state.ledger,
          image: event.image,
        }),
        "ask-planner",
      )
    }

    case "propose": {
      if (event.kind !== "planner-replied") return unexpected(state, event)
      const spent = spend(state, event.promptTokens)

      const parsed = ComputerProposal.parseProposal(event.text)
      if (!parsed.ok) {
        return reprompt(spent, ComputerProposal.repairPrompt({ parseFailure: parsed.issue }), "unreadable reply")
      }
      const draft = parsed.draft
      const issues = ComputerProposal.structuralIssues(draft)
      const errors = ComputerProposal.errorsOf(issues)
      if (errors.length > 0) {
        return reprompt(spent, ComputerProposal.repairPrompt({ issues }), `rejected: ${errors[0]?.code}`)
      }

      if (draft.abstain === true) {
        const abstained: State = {
          ...spent,
          pending: {
            observation: draft.observation ?? ComputerLedger.ABSENT,
            summary: "abstain",
            expect: draft.reason ?? ComputerLedger.ABSENT,
            signature: "",
            kind: "cursor",
          },
          consecutiveAbstains: spent.consecutiveAbstains + 1,
          noProgress: spent.noProgress + 1,
          repeatEpisode: 0,
        }
        return settle(record(abstained, { verdict: "abstained" }))
      }

      if (draft.claim_done === true) {
        const claiming: State = {
          ...spent,
          phase: "adjudicate-claim",
          consecutiveAbstains: 0,
          repeatEpisode: 0,
          pending: {
            observation: draft.observation ?? ComputerLedger.ABSENT,
            summary: "claim_done",
            expect: draft.evidence ?? ComputerLedger.ABSENT,
            signature: "",
            kind: "cursor",
          },
        }
        return ask(
          claiming,
          ComputerPrompt.adjudicator({ checkpoint: terminalCheckpoint(state.spec), image: spent.image }),
          "ask-adjudicator",
        )
      }

      const described: Pending = {
        observation: draft.observation ?? ComputerLedger.ABSENT,
        summary: ComputerLedger.summarizeAction(draft.action),
        expect: draft.expect ?? ComputerLedger.ABSENT,
        signature: "",
      }
      const actionKind = draft.action?.kind?.trim() ?? ""
      if (ComputerProposal.isPointerKind(actionKind)) {
        const target = draft.action?.target?.trim() ?? ""
        const issue = groundingLabelRefusal(target)
        if (issue !== undefined) {
          return reprompt(
            spent,
            `The harness REFUSED the grounding label ${JSON.stringify(target)}: ${issue}. ` +
              "Use the control's visible label and nothing else.\n\nRe-emit the WHOLE proposal, corrected.",
            "refused: bad grounding label",
            described,
          )
        }
        const grounding: State = {
          ...spent,
          phase: "ground",
          pending: described,
          groundingDraft: draft,
          groundingReplies: 0,
          groundingPoints: [],
          groundingIssues: [],
        }
        return ask(grounding, ComputerPrompt.grounder({ label: target, image: spent.image }), "ask-grounder")
      }
      return scheduleAction(spent, draft, described)
    }

    case "ground": {
      if (event.kind !== "grounder-replied") return unexpected(state, event)
      const spent = spend(state, event.promptTokens)
      const grounded = ComputerPrompt.parseGrounding(event.text)
      if (state.groundingDraft === undefined || state.pending === undefined)
        return voided(spent, "protocol", "the grounder replied without a pending planner proposal")
      const converted = grounded.ok
        ? ComputerCoordinates.toPixels(grounded.point, state.spec.space, state.spec.viewport)
        : undefined
      const sampled: State = {
        ...spent,
        groundingReplies: state.groundingReplies + 1,
        groundingPoints:
          grounded.ok && converted?.ok ? [...state.groundingPoints, grounded.point] : state.groundingPoints,
        groundingIssues: !grounded.ok
          ? [...state.groundingIssues, grounded.issue]
          : converted !== undefined && !converted.ok
            ? [...state.groundingIssues, describeConversion(converted.error, "grounded point")]
            : state.groundingIssues,
      }
      if (sampled.groundingReplies < ComputerGroundingConsensus.SAMPLE_COUNT) {
        const label = state.groundingDraft.action?.target?.trim() ?? ""
        return ask(sampled, ComputerPrompt.grounder({ label, image: state.image }), "ask-grounder")
      }
      const consensus = ComputerGroundingConsensus.vote({
        points: sampled.groundingPoints,
        requested: sampled.groundingReplies,
        space: state.spec.space,
        viewport: state.spec.viewport,
      })
      if (!consensus.ok) {
        const issues = sampled.groundingIssues.length
          ? ` Grounding issues: ${[...new Set(sampled.groundingIssues)].join("; ")}.`
          : ""
        return reprompt(
          sampled,
          `The blind grounder did not reach spatial consensus (${consensus.reason}).${issues} ` +
            "Choose a different visible label or abstain.\n\nRe-emit the WHOLE proposal, corrected.",
          "grounding consensus failed",
          state.pending,
        )
      }
      return scheduleAction(sampled, state.groundingDraft, state.pending, consensus.point)
    }

    case "preaction-capture": {
      if (event.kind !== "captured") return unexpected(state, event)
      if (!event.capture.ok)
        return blocked(state, "capture-failed", `the pre-action frame was not captured: ${event.capture.reason}`)
      if (event.image === undefined)
        return blocked(state, "capture-failed", "the pre-action capture produced no image for the grounded critic")
      if (state.preactionTarget === undefined || state.preparedAction === undefined || state.pending === undefined)
        return voided(state, "protocol", "the pre-action capture arrived without a parked pointer action")
      const checking: State = { ...state, phase: "preaction-critique" }
      return ask(
        checking,
        ComputerPrompt.preActionCritic({
          action: state.pending.summary,
          label: state.preactionTarget.label,
          point: state.preactionTarget.point,
          crop: state.preactionTarget.crop,
          ledger: state.ledger,
          image: event.image,
        }),
        "ask-preaction-critic",
      )
    }

    case "preaction-critique": {
      if (event.kind !== "preaction-critiqued") return unexpected(state, event)
      const spent = spend(state, event.promptTokens)
      if (state.preparedAction === undefined || state.pending === undefined)
        return voided(spent, "protocol", "the pre-action critic replied without a parked pointer action")
      const critique = ComputerPrompt.parsePreActionCritique(event.text)
      if (!critique.ok) {
        return reprompt(
          spent,
          `The harness REFUSED to act because the grounded safety check was unreadable (${critique.issue}). ` +
            "Re-ground from the current screen, choose a different target, or abstain.\n\nRe-emit the WHOLE proposal, corrected.",
          "refused: unreadable pre-action critique",
          state.pending,
        )
      }
      if (!critique.approve) {
        return reprompt(
          spent,
          `The harness REFUSED to act after checking the point against the current screen: ${critique.reason}. ` +
            "Re-ground from this screen, choose a different target, or abstain.\n\nRe-emit the WHOLE proposal, corrected.",
          "refused: pre-action critique",
          state.pending,
        )
      }
      return {
        state: {
          ...spent,
          phase: "act",
          preparedAction: undefined,
          preactionTarget: undefined,
        },
        command: state.preparedAction,
      }
    }

    case "act": {
      if (event.kind === "act-failed") {
        const failed = record(state, { verdict: `act-failed: ${event.reason}` })
        return settle({ ...failed, noProgress: failed.noProgress + 1, pending: undefined, repeatEpisode: 0 })
      }
      if (event.kind !== "acted") return unexpected(state, event)

      const attribution = ComputerEvidence.attribute(event.evidence)

      if (attribution.kind === "capture-failed") {
        return blocked(
          state,
          "capture-failed",
          `${attribution.failed.map((f) => `${f.capture} (${f.reason})`).join(", ")} — ${attribution.advice}`,
        )
      }

      const verified: State = {
        ...state,
        phase: "adjudicate-step",
        image: event.image ?? state.image,
        pending: state.pending === undefined ? undefined : { ...state.pending, attribution },
      }
      return ask(
        verified,
        ComputerPrompt.adjudicator({
          prediction: state.pending?.expect,
          checkpoint: state.spec.checkpoints[state.checkpointIndex],
          image: verified.image,
        }),
        "ask-adjudicator",
      )
    }

    case "adjudicate-claim": {
      if (event.kind !== "adjudicated") return unexpected(state, event)
      const spent = spend(state, event.promptTokens)
      const parsed = ComputerPrompt.parseAdjudication(event.text)
      if (parsed.ok && parsed.reply.checkpoint === "yes") {
        const checkpoint = terminalCheckpoint(spent.spec)
        if (checkpoint === undefined)
          return voided(spent, "protocol", "a claim was adjudicated without a terminal checkpoint")
        return verifyOrContinue(spent, checkpoint, { kind: "claim" }, confirmClaim(spent))
      }
      const rejected = record(spent, {
        verdict: parsed.ok ? "claim REJECTED" : "claim unreadable",
      })
      return settle({ ...rejected, noProgress: rejected.noProgress + 1, pending: undefined })
    }

    case "adjudicate-step": {
      if (event.kind !== "adjudicated") return unexpected(state, event)
      const spent = spend(state, event.promptTokens)
      const parsed = ComputerPrompt.parseAdjudication(event.text)
      const attribution = spent.pending?.attribution
      const advanced = parsed.ok && parsed.reply.checkpoint === "yes"

      const noEffect = attribution?.kind === "no-visible-effect"
      const signature = spent.pending?.signature
      const consecutiveNoEffect = !noEffect
        ? 0
        : spent.consecutiveNoEffect > 0 && spent.lastNoEffect !== undefined && spent.lastNoEffect !== signature
          ? spent.consecutiveNoEffect + 1
          : 1

      const verdict = attribution === undefined ? "no verdict" : attribution.kind
      const predicted = parsed.ok && parsed.reply.predicted !== undefined ? `/pred:${parsed.reply.predicted}` : ""

      const measured: Measured = {
        verdict: `${verdict}${predicted}`,
        consecutiveNoEffect,
        ...(noEffect && signature !== undefined ? { lastNoEffect: signature } : {}),
        attributed: attribution?.kind === "attributed",
      }

      if (advanced) {
        const confirming: State = { ...spent, phase: "confirm-checkpoint", confirming: measured, awarding: 1 }
        return ask(
          confirming,
          ComputerPrompt.adjudicator({
            checkpoint: spent.spec.checkpoints[spent.checkpointIndex],
            image: spent.image,
          }),
          "ask-adjudicator",
        )
      }

      const lookahead = spent.spec.checkpoints[spent.checkpointIndex + 1]
      if (lookahead !== undefined) {
        const probing: State = { ...spent, phase: "lookahead-checkpoint", confirming: measured }
        return ask(
          probing,
          ComputerPrompt.adjudicator({ checkpoint: lookahead, image: spent.image }),
          "ask-adjudicator",
        )
      }
      return settleMeasured(spent, measured, 0)
    }

    case "lookahead-checkpoint": {
      if (event.kind !== "adjudicated") return unexpected(state, event)
      const spent = spend(state, event.promptTokens)
      const measured = state.confirming
      if (measured === undefined) {
        return voided(spent, "protocol", "a checkpoint lookahead arrived with no parked measurement to settle")
      }
      const parsed = ComputerPrompt.parseAdjudication(event.text)
      const overshot = parsed.ok && parsed.reply.checkpoint === "yes"
      if (!overshot) return settleMeasured(spent, measured, 0)
      const confirming: State = { ...spent, phase: "confirm-checkpoint", confirming: measured, awarding: 2 }
      return ask(
        confirming,
        ComputerPrompt.adjudicator({
          checkpoint: spent.spec.checkpoints[spent.checkpointIndex + 1],
          image: spent.image,
        }),
        "ask-adjudicator",
      )
    }

    case "confirm-checkpoint": {
      if (event.kind !== "adjudicated") return unexpected(state, event)
      const spent = spend(state, event.promptTokens)
      const measured = state.confirming
      if (measured === undefined) {
        return voided(spent, "protocol", "a checkpoint confirmation arrived with no parked measurement to settle")
      }
      const parsed = ComputerPrompt.parseAdjudication(event.text)
      const confirmed = parsed.ok && parsed.reply.checkpoint === "yes"
      if (!confirmed) return settleMeasured(spent, measured, 0, true)
      const awarding = state.awarding ?? 1
      const checkpoint = spent.spec.checkpoints[spent.checkpointIndex + awarding - 1]
      if (checkpoint === undefined)
        return voided(spent, "protocol", `checkpoint award ${awarding} has no target checkpoint`)
      return verifyOrContinue(
        spent,
        checkpoint,
        { kind: "step", measured, awarding },
        settleMeasured(spent, measured, awarding),
      )
    }

    case "verify-checkpoint": {
      if (event.kind !== "checkpoint-verified") return unexpected(state, event)
      const continuation = state.verification
      if (continuation === undefined)
        return voided(state, "protocol", "a programmatic checkpoint verdict arrived without a continuation")
      if (event.result === "unavailable") {
        return blocked(
          state,
          "checkpoint-verifier-unavailable",
          `the declared checkpoint verifier is unavailable: ${event.evidence}`,
        )
      }
      if (continuation.kind === "claim") {
        if (event.result === "pass") return confirmClaim(state)
        const rejected = record({ ...state, verification: undefined }, { verdict: "claim verifier REJECTED" })
        return settle({ ...rejected, noProgress: rejected.noProgress + 1, pending: undefined })
      }
      return event.result === "pass"
        ? settleMeasured({ ...state, verification: undefined }, continuation.measured, continuation.awarding)
        : settleMeasured({ ...state, verification: undefined }, continuation.measured, 0, true)
    }
  }
}

export const start = (spec: TaskSpec): Transition => next(initial(spec), { kind: "start" })
