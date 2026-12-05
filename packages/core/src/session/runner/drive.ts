export * as SessionDrive from "./drive"

import { ExitAnswer } from "../../tool/exit-answer"


export type DriveType = "goal-oriented"

export interface DriveSession {
  readonly type?: string
  readonly result?: unknown
}

export interface DriveState {
  rounds: number
  readonly startedAt: number
  stagnantRounds: number
  progressKey?: string
}

export interface GoalContext {
  readonly goal?: string
  readonly acceptedExit?: boolean
  readonly steps: ReadonlyArray<{
    readonly text: string
    readonly status: string
    readonly verdict: { readonly check: string; readonly evidence: string } | null
  }>
}

export const initialState = (nowMs: number): DriveState => ({ rounds: 0, startedAt: nowMs, stagnantRounds: 0 })

export type DriveDecision =
  | { readonly kind: "continue"; readonly message: string }
  | { readonly kind: "sleep"; readonly milliseconds: number; readonly message: string }
  | { readonly kind: "idle" }
  | { readonly kind: "terminated" }

export const driveType = (session: DriveSession | undefined): DriveType | undefined =>
  session?.type === "goal-oriented" ? session.type : undefined

const SUB_AGENT_CONTINUE =
  "You are a delegated worker and your parent remains waiting for your result. You have not called `exit`, " +
  "so this worker is not complete. Continue the assigned task, or if it is genuinely finished call the `exit` " +
  "tool with a short result summary."

const interactiveContinue = (toolsAsViscerals: boolean) =>
  `${ExitAnswer.ruleFor(toolsAsViscerals)} If work remains, finish it first, then call \`exit\`.`

const goalContinue = (context: GoalContext | undefined) => {
  const goal = context?.goal?.trim()
  const next = context?.steps.find((step) => step.status !== "completed" || step.verdict === null)
  if (goal && context?.steps.length && !next)
    return (
      `The evaluation record has accepted every plan step for this goal: ${goal}\n` +
      "Close this work unit with an explicit `exit` call and a concise result summary. The officer will sleep until new steering arrives or the ten-minute recheck wakes it."
    )
  return (
    "You are an unattended goal-oriented session — no user is present and none will reply. " +
    (goal
      ? "Your durable goal is set out at the end of your system prompt. Work it.\n"
      : "No durable goal is set for this session. Work the request that opened it, then `exit` with a short result summary.\n") +
    (next
      ? `Take the next unfinished plan step now: ${next.text}\n`
      : "Write a short ordered plan with `todowrite`, then take its first concrete step.\n") +
    "Keep the plan current with `todowrite`. A step is not verified merely because " +
    "you mark it completed; the kernel records a verdict only after its check runs. If the goal is " +
    "reached, call the `exit` tool to checkpoint this work unit. The officer remains alive until Stop. " +
    "If an external condition prevents progress for now, say what you are waiting for; the harness will " +
    "pause without consuming model capacity and try again later."
  )
}

export const UNATTENDED_SLEEP_MS = 10 * 60_000

export type ReplyAs = "note" | "user"

export const WAIT_REPLY_DEFAULT = "No one is going to reply. Continue on your own."

export type CarryOn = { readonly kind: "reply"; readonly text: string; readonly as: ReplyAs } | { readonly kind: "silent" }

export const insteadOfWaiting = (
  officer:
    | {
        readonly waitForInput?: boolean | undefined
        readonly waitReply?: string | undefined
        readonly waitReplyAs?: ReplyAs | undefined
      }
    | undefined,
): CarryOn | undefined => {
  if (officer?.waitForInput !== false) return undefined
  const as: ReplyAs = officer.waitReplyAs === "user" ? "user" : "note"
  if (officer.waitReply === undefined) return { kind: "reply", text: WAIT_REPLY_DEFAULT, as }
  const written = officer.waitReply.trim()
  return written === "" ? { kind: "silent" } : { kind: "reply", text: written, as }
}
const STAGNANT_ROUNDS_BEFORE_SLEEP = 6

export const assignedGoal = (input: {
  readonly officerGoal: string | undefined
  readonly component: unknown
}): string | undefined => {
  if (typeof input.officerGoal === "string" && input.officerGoal.trim()) return input.officerGoal
  const value = input.component
  return typeof value === "object" && value !== null && "text" in value ? String(value.text) : undefined
}

export const unattendedMode = (input: {
  readonly operationMode: "interactive" | "unattended" | undefined
  readonly sessionType: string | undefined
}): boolean =>
  input.operationMode === "unattended" || (input.operationMode === undefined && input.sessionType === "goal-oriented")

const progressKey = (context: GoalContext | undefined): string =>
  JSON.stringify((context?.steps ?? []).map((step) => [step.status, step.verdict?.check ?? null]))

export interface DriveAttendance {
  readonly operationMode: "interactive" | "unattended" | undefined
  readonly exitReminders?: boolean | undefined
  readonly toolsAsViscerals?: boolean
  readonly held?: boolean
}

export const HELD_REST =
  "You are still held in place. Nothing that acts can run until you are released, so there is no step to take now; " +
  "think, plan, remember or schedule if it helps, and pick the work up when you are let go."

export const mayEndWithoutExit = (input: {
  readonly shortChat: boolean
  readonly sessionType: string | undefined
  readonly operationMode: "interactive" | "unattended" | undefined
  readonly exitReminders: boolean | undefined
}): boolean =>
  input.shortChat ||
  (input.exitReminders === false &&
    input.sessionType !== "sub-agent" &&
    !unattendedMode({ operationMode: input.operationMode, sessionType: input.sessionType }))

export const decide = (
  session: DriveSession | undefined,
  state: DriveState,
  _nowMs: number,
  context?: GoalContext,
  attendance?: DriveAttendance,
): DriveDecision => {
  const declared = driveType(session)
  const goalDrive = unattendedMode({ operationMode: attendance?.operationMode, sessionType: session?.type })
  const effective: DriveType | undefined = goalDrive ? "goal-oriented" : declared === "goal-oriented" ? undefined : declared
  if (session !== undefined && session.result !== undefined && effective !== "goal-oriented")
    return { kind: "terminated" }
  if (session !== undefined && attendance?.held === true)
    return effective === "goal-oriented" ? { kind: "sleep", milliseconds: UNATTENDED_SLEEP_MS, message: HELD_REST } : { kind: "idle" }
  if (session?.type === "sub-agent") return { kind: "continue", message: SUB_AGENT_CONTINUE }
  if (session === undefined) return { kind: "idle" }
  if (effective === undefined)
    return mayEndWithoutExit({
      shortChat: false,
      sessionType: session.type,
      operationMode: attendance?.operationMode,
      exitReminders: attendance?.exitReminders,
    })
      ? { kind: "idle" }
      : { kind: "continue", message: interactiveContinue(attendance?.toolsAsViscerals === true) }
  if (effective === "goal-oriented") {
    if (context?.acceptedExit === true)
      return {
        kind: "sleep",
        milliseconds: UNATTENDED_SLEEP_MS,
        message:
          "Ten minutes have passed since your last accepted exit. Re-check the environment and the durable goal now, then continue with the next concrete action or request another checkpoint with `exit`.",
      }
    const key = progressKey(context)
    if (state.progressKey === key) state.stagnantRounds++
    else {
      state.progressKey = key
      state.stagnantRounds = 0
    }
    if (state.stagnantRounds >= STAGNANT_ROUNDS_BEFORE_SLEEP)
      return {
        kind: "sleep",
        milliseconds: UNATTENDED_SLEEP_MS,
        message:
          "Ten minutes have passed. Re-check the environment and the durable goal now. Continue with the next " +
          "concrete action if progress is possible; if the goal is reached, checkpoint the work unit with `exit`.",
      }
  }
  return { kind: "continue", message: goalContinue(context) }
}
