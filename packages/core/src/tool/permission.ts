export * as PermissionTool from "./permission"

import { ToolFailure } from "@novaclaw/llm"
import { DateTime, Effect, Layer, Schema } from "effect"
import { makeLocationNode } from "../effect/app-node"
import { EventV2 } from "../event"
import { PermissionV2 } from "../permission"
import { SessionEvent } from "../session/event"
import { SessionMessage } from "../session/message"
import {
  attendedRoot,
  autoCeiling,
  AUTO_UNATTENDED_CEILING,
  autoResolvedMode,
  chainAutoGrant,
  EFFECTIVE_CONFIG_DEFAULTS,
  modeRank,
  moreRestrictive,
  resolveSessionConfig,
  rootAttendance,
  type PermissionMode,
} from "../session/config-resolve"
import type { SessionSchema } from "../session/schema"
import { SessionStore } from "../session/store"
import { SessionAutoGrant } from "../session/auto-grant"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "permission"

export const PRIVILEGED_ACTION = `${name}_privileged`

export const ASSERT_ABOVE: PermissionMode = "bypass"

export const MIN_JUSTIFICATION_CHARS = 12

export const MODE_LABEL: Readonly<Record<PermissionMode, string>> = {
  plan: "Analyze",
  ask: "Ask",
  surgical: "Surgical",
  bypass: "Modify",
  yolo: "Admin",
}

export const MODE_MEANING: Readonly<Record<PermissionMode, string>> = {
  plan: "read and search only — no edits, no new files, no shell, no js",
  ask: "every change and every shell command stops for the user's approval first",
  surgical: "precise edits and new files, but no whole-file overwrites",
  bypass: "act freely INSIDE this chat's working folder; outside it is still refused",
  yolo: "act freely anywhere on this computer, including outside the working folder",
}

const named = (mode: PermissionMode) => `${mode} ("${MODE_LABEL[mode]}")`

export const needsApproval = (target: PermissionMode): boolean => modeRank(target) > modeRank(ASSERT_ABOVE)

export const justificationProblem = (justification: string): string | undefined => {
  const trimmed = justification.trim()
  if (trimmed.length === 0)
    return "`justification` was empty. This tool exists so the reason is on the record in your own words — a level nobody can explain is a level you should not take."
  if (trimmed.length < MIN_JUSTIFICATION_CHARS)
    return `\`justification\` is too short (${trimmed.length} characters; at least ${MIN_JUSTIFICATION_CHARS} are required). Say what you are about to do and why this level is needed for it.`
  return undefined
}


export type Op = "raise" | "lower"

export interface State {
  readonly current: PermissionMode
  readonly ceiling: PermissionMode
  readonly resolvedMode: PermissionMode
  readonly attended: boolean
}

export type Decision =
  | { readonly kind: "refused"; readonly message: string }
  /** The session already holds exactly this level. No write, and no false claim of one. */
  | { readonly kind: "unchanged"; readonly message: string }
  /** Grant it. `approval` means "assert first, and only write if the user says yes". */
  | { readonly kind: "granted"; readonly approval: boolean }

export const decide = (input: {
  readonly op: Op
  readonly target: PermissionMode
  readonly justification: string
  readonly state: State
}): Decision => {
  const { op, target, state } = input
  const problem = justificationProblem(input.justification)
  if (problem !== undefined)
    return { kind: "refused", message: `Your permission level is unchanged (${named(state.current)}). ${problem}` }

  const targetRank = modeRank(target)
  const currentRank = modeRank(state.current)

  if (targetRank === currentRank)
    return {
      kind: "unchanged",
      message:
        `Nothing changed: this chat is already at ${named(state.current)} — ${MODE_MEANING[state.current]}. ` +
        (modeRank(state.current) > modeRank(state.ceiling)
          ? `⚠️ You hold this level because the USER set it, and it is above what you may grant yourself here ` +
            `(${named(state.ceiling)}). If you lower yourself, you cannot come back to ${named(state.current)}.`
          : `Call this tool again only when you actually want a DIFFERENT level.`),
    }

  if (op === "raise" && targetRank < currentRank)
    return {
      kind: "refused",
      message:
        `Refused, and nothing changed (still ${named(state.current)}): ${named(target)} is LESS capable than ` +
        `${named(state.current)}, so that is a lowering, not a raise. Call it again with {"op":"lower"} if that is ` +
        `what you meant.`,
    }
  if (op === "lower" && targetRank > currentRank)
    return {
      kind: "refused",
      message:
        `Refused, and nothing changed (still ${named(state.current)}): ${named(target)} is MORE capable than ` +
        `${named(state.current)}, so that is a raise, not a lowering. Call it again with {"op":"raise"} if that is ` +
        `what you meant — raising is bounded, lowering is not.`,
    }

  if (op === "raise" && targetRank > modeRank(state.ceiling)) {
    const reason =
      !state.attended && targetRank > modeRank(AUTO_UNATTENDED_CEILING)
        ? `this chain is UNATTENDED (or its root could not be read), and an unattended session may never grant ` +
          `itself more than ${named(AUTO_UNATTENDED_CEILING)} — nobody is present to say no, so the cap is not ` +
          `negotiable and no approval prompt can lift it.`
        : targetRank > modeRank(state.resolvedMode)
          ? `the user set this chat to ${named(state.resolvedMode)}, and you may never grant yourself more than the ` +
            `user picked. Ask the user to change the chat's permission mode if you genuinely need more.`
          : `a session above you in this chain lowered itself, and a child can never out-rank its chain.`
    return {
      kind: "refused",
      message:
        `Refused, and nothing changed (still ${named(state.current)}): ${named(target)} is above the most this ` +
        `chat may grant itself, which is ${named(state.ceiling)} — ${reason} You can still work at ` +
        `${named(state.ceiling)} or below.`,
    }
  }

  return { kind: "granted", approval: op === "raise" && needsApproval(target) }
}

export const grantedMessage = (input: {
  readonly op: Op
  readonly target: PermissionMode
  readonly previous: PermissionMode
  readonly justification: string
  readonly state: State
}): string =>
  [
    `Permission level ${input.op === "raise" ? "RAISED" : "LOWERED"} from ${named(input.previous)} to ` +
      `${named(input.target)} for this chat. You now own this level: ${MODE_MEANING[input.target]}.`,
    `You wrote: "${input.justification.trim()}"`,
    `The most this chat may grant itself is ${named(input.state.ceiling)}` +
      (input.state.attended
        ? ""
        : ` (this chain is unattended, so ${named(AUTO_UNATTENDED_CEILING)} is the hard cap)`) +
      `. Sessions you spawn from here can never out-rank you.`,
    `This self-chosen level is saved for this chat and survives an instance restart. It does NOT change ` +
      `the user-owned ceiling (${named(input.state.resolvedMode)}).`,
  ].join(" ")


const Mode = SessionMessage.PermissionMode

export const Input = Schema.Struct({
  op: Schema.Literals(["raise", "lower"]).annotate({
    description:
      '"lower" to give up capability (always permitted, never asks), "raise" to take it back. The word must ' +
      "match the direction of `mode` on the ladder, or the call is refused.",
  }),
  mode: Mode.annotate({
    description:
      "The level you are taking, from least to most capable: plan (read only) · ask (every change asks the " +
      "user) · surgical (edits, no whole-file overwrites) · bypass (act freely inside this chat's folder) · " +
      "yolo (act freely anywhere on this computer).",
  }),
  justification: Schema.String.annotate({
    description:
      "WHY, in your own words — what you are about to do and why this level is needed for it. It goes on the " +
      "record for the user to read afterwards. It is required; a blank or perfunctory one is refused.",
  }),
})

const StructuredOutput = Schema.Struct({
  changed: Schema.Boolean,
  mode: Mode,
  previous: Mode,
  ceiling: Mode,
})
export const Output = Schema.Struct({ ...StructuredOutput.fields, message: Schema.String })
export type Output = typeof Output.Type

export const description =
  "Set YOUR OWN permission level for this chat, and own it. Lower yourself to the least capability the work " +
  "actually needs, and raise yourself back — in writing — when you need more. " +
  '{"op":"lower","mode":"plan","justification":"reading the codebase first; I will not change anything yet"} · ' +
  '{"op":"raise","mode":"bypass","justification":"the plan is agreed; I now need to edit src/ to apply it"}. ' +
  "LOWERING is always permitted and never asks. RAISING can never go above the mode the user picked for this " +
  "chat (and never above bypass when nobody is attending), so it is a way back to what you had, not a way " +
  "past it; the refusal names the bound when it bites. A `justification` is required on every call — that is " +
  "the point of the tool, not paperwork. The level applies to the very next tool call and to every session " +
  "you spawn afterwards, and survives an instance restart."

const failure = (message: string) => new ToolFailure({ message })

export const metadata = { description, input: Input, output: Output, structured: StructuredOutput } as const

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const permission = yield* PermissionV2.Service
    const sessions = yield* SessionStore.Service
    const autoGrants = yield* SessionAutoGrant.Service
    const events = yield* EventV2.Service
    const get = (id: string) => sessions.get(id as SessionSchema.ID)

    yield* tools
      .register({
        [name]: Tool.withDeferred(
          Tool.make({
            ...metadata,
            toStructuredOutput: ({ output }) => ({
              changed: output.changed,
              mode: output.mode,
              previous: output.previous,
              ceiling: output.ceiling,
            }),
            toModelOutput: ({ output }) => [{ type: "text", text: output.message }],
            execute: (input, context) =>
              Effect.gen(function* () {
                const sessionID = String(context.sessionID)
                const row = yield* sessions.get(context.sessionID)
                if (row === undefined)
                  return yield* failure("Nothing changed: this session has no record, so it has no permission level.")

                const resolved = yield* resolveSessionConfig(EFFECTIVE_CONFIG_DEFAULTS, sessionID, get)
                const rootType = yield* rootAttendance(sessionID, get)
                const ancestorGrant =
                  row.parentID === undefined
                    ? undefined
                    : yield* chainAutoGrant(String(row.parentID), get, autoGrants.mode)
                const ownGrant = yield* autoGrants.mode(sessionID)
                const chainGrant =
                  ownGrant === undefined
                    ? ancestorGrant
                    : ancestorGrant === undefined
                      ? ownGrant
                      : moreRestrictive(ownGrant, ancestorGrant)

                const state: State = {
                  resolvedMode: resolved.permissionMode,
                  attended: attendedRoot(rootType),
                  ceiling: autoCeiling({ resolvedMode: resolved.permissionMode, rootType, ancestorGrant }),
                  current: autoResolvedMode({
                    resolvedMode: resolved.permissionMode,
                    rootType,
                    grant: chainGrant,
                  }),
                }

                const decision = decide({
                  op: input.op,
                  target: input.mode,
                  justification: input.justification,
                  state,
                })
                const unchanged = {
                  changed: false,
                  mode: state.current,
                  previous: state.current,
                  ceiling: state.ceiling,
                }
                if (decision.kind === "refused") return yield* failure(decision.message)
                if (decision.kind === "unchanged") return { ...unchanged, message: decision.message }

                if (decision.approval)
                  yield* permission.assert({
                    action: PRIVILEGED_ACTION,
                    resources: [input.mode],
                    save: [input.mode],
                    metadata: {
                      from: state.current,
                      ceiling: state.ceiling,
                      justification: input.justification.trim(),
                    },
                    sessionID: context.sessionID,
                    agent: context.agent,
                    source: {
                      type: "tool" as const,
                      messageID: context.assistantMessageID,
                      callID: context.toolCallID,
                    },
                  })

                const timestamp = yield* DateTime.now
                const justification = input.justification.trim()
                yield* events.publish(
                  SessionEvent.PermissionChanged,
                  {
                    sessionID: context.sessionID,
                    timestamp,
                    messageID: SessionMessage.ID.create(),
                    op: input.op,
                    previous: state.current,
                    mode: input.mode,
                    ceiling: state.ceiling,
                    justification,
                  },
                  {
                    commit: () =>
                      autoGrants.set(sessionID, {
                        mode: input.mode,
                        justification,
                        at: DateTime.toEpochMillis(timestamp),
                      }),
                  },
                )
                return {
                  changed: true,
                  mode: input.mode,
                  previous: state.current,
                  ceiling: state.ceiling,
                  message: grantedMessage({
                    op: input.op,
                    target: input.mode,
                    previous: state.current,
                    justification: input.justification,
                    state,
                  }),
                }
              }).pipe(
                Effect.mapError((error) => {
                  if (error instanceof ToolFailure) return error
                  const denial = PermissionV2.denialMessage(error)
                  if (denial) return failure(`Your permission level is unchanged. ${denial}`)
                  return failure(
                    `Your permission level is unchanged. ${name} failed: ${
                      error instanceof Error ? error.message : String(error)
                    }`,
                  )
                }),
              ),
          }),
        ),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/permission",
  layer,
  deps: [ToolRegistry.node, PermissionV2.node, SessionStore.node, SessionAutoGrant.node, EventV2.node],
})
