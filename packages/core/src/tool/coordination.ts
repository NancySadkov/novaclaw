export * as CoordinationTool from "./coordination"

import { ToolFailure } from "@novaclaw/llm"
import { Effect, Layer, Schema } from "effect"
import { AgentCoordinationEvent } from "@novaclaw/schema/agent-coordination-event"
import { AgentV2 } from "../agent"
import { Coordination } from "../coordination"
import { Database } from "../database/database"
import { makeLocationNode } from "../effect/app-node"
import { EventV2 } from "../event"
import { ColleagueHandoff } from "../session/colleague-handoff"
import { SessionSchema } from "../session/schema"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"


export const name = "coordination"

const ListOp = Schema.Struct({
  op: Schema.Literal("list"),
  supervisor: Schema.optional(
    Schema.String.annotate({
      description: "Whose team to show, by name. Defaults to your own superior (or you when you have none).",
    }),
  ),
})

const SetOp = Schema.Struct({
  op: Schema.Literal("set"),
  title: Schema.String.annotate({
    description:
      "One to three words naming the work, shown on your card in the officers list. The short name " +
      "a teammate reads at a glance, not a second description.",
  }),
  task: Schema.String.annotate({
    description:
      "One short line: what you are working on, in your own terms. It is re-read after every " +
      "compaction and shown to your superior and team, so keep it current and concrete.",
  }),
})

const ClearOp = Schema.Struct({
  op: Schema.Literal("clear"),
})

const AssignOp = Schema.Struct({
  op: Schema.Literal("assign"),
  officer: Schema.String.annotate({ description: "A direct report, by name (from `list`)." }),
  title: Schema.optional(
    Schema.String.annotate({
      description:
        "One to three words naming the work, shown on their card in the officers list. " +
        "Required when assigning; omit it when clearing with an empty task.",
    }),
  ),
  task: Schema.String.annotate({
    description: "The task to assign. An empty string clears that officer's task.",
  }),
})

export const Input = Schema.Union([ListOp, SetOp, ClearOp, AssignOp])

const Output = Schema.Struct({ ok: Schema.Boolean, message: Schema.String })
type Output = typeof Output.Type

export const toModelOutput = (output: Output) => [{ type: "text" as const, text: output.message }]

const actorName = (agent: AgentV2.Info | undefined, selfID: string): string =>
  agent?.name?.trim() || agent?.title?.trim() || selfID

const checkTitle = (title: string | undefined): Effect.Effect<string, ToolFailure> =>
  title === undefined
    ? Effect.fail(
        new ToolFailure({
          message:
            "Name the work in one to three words as `title`, alongside the task itself — " +
            "that title is what the officers list shows on the card.",
        }),
      )
    : title.trim().length === 0
      ? Effect.fail(
          new ToolFailure({
            message: "Name the work in one to three words as `title`, or use `clear` to remove the task.",
          }),
        )
      : title.trim().length > Coordination.TITLE_MAX
        ? Effect.fail(new ToolFailure({ message: Coordination.titleTooLongNotice(title.trim().length) }))
        : Coordination.titleWordCount(title) < Coordination.TITLE_WORDS_MIN ||
            Coordination.titleWordCount(title) > Coordination.TITLE_WORDS_MAX
          ? Effect.fail(new ToolFailure({ message: Coordination.badTitleNotice(title) }))
          : Effect.succeed(title.trim())

const checkTask = (task: string): Effect.Effect<string, ToolFailure> =>
  task.trim().length === 0
    ? Effect.fail(new ToolFailure({ message: "Name the task, or use `clear` to remove it." }))
    : task.trim().length > Coordination.TASK_MAX
      ? Effect.fail(new ToolFailure({ message: Coordination.taskTooLongNotice(task.trim().length) }))
      : Effect.succeed(task.trim())

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const agents = yield* AgentV2.Service
    const handoff = yield* ColleagueHandoff.Service
    const events = yield* EventV2.Service
    const { db } = yield* Database.Service

    const announce = (
      sessionID: SessionSchema.ID,
      selfID: string,
      self: AgentV2.Info,
      verb: string,
    ): Effect.Effect<string> =>
      Effect.gen(function* () {
        const roster = yield* agents.all()
        const superior = AgentV2.resolveSuperior(selfID, self.superior, roster, { includePaused: true })
        if (superior === undefined || AgentV2.kindOf(superior) !== "agent") return ""
        if (superior.teamCoordination === false) return ""
        const peers = AgentV2.directReports(String(superior.id), roster)
          .map((candidate) => String(candidate.id))
          .filter((id) => id !== selfID)
        const recipients = [...new Set([String(superior.id), ...peers])]
        if (recipients.length === 0) return ""
        const message = `[coordination] ${actorName(self, selfID)} ${verb}.`
        if (recipients.length === 1) {
          const outcome = yield* handoff
            .deliver({ from: sessionID, colleague: recipients[0]!, message })
            .pipe(Effect.catchCause(() => Effect.succeed(undefined)))
          return outcome?.delivered === false
            ? ` Could not notify ${recipients[0]}: ${outcome.refused ?? "no reason given"}.`
            : ""
        }
        const outcome = yield* handoff
          .deliverGroup({ from: sessionID, colleagues: recipients, message })
          .pipe(Effect.catchCause(() => Effect.succeed(undefined)))
        if (outcome === undefined) return " Your team could not be notified."
        const failed = [
          outcome.refused,
          ...(outcome.missing.length > 0 ? [`${outcome.missing.join(", ")} unreachable`] : []),
        ]
          .filter((part) => part !== undefined)
          .join("; ")
        return failed.length > 0 ? ` Some were not notified: ${failed}.` : ""
      })

    const notifySet = (agent: string, title: string, task: string): Effect.Effect<void> =>
      events
        .publish(AgentCoordinationEvent.Updated, { agent, title, task })
        .pipe(Effect.asVoid, Effect.catchCause(() => Effect.void))

    const notifyCleared = (agent: string): Effect.Effect<void> =>
      events
        .publish(AgentCoordinationEvent.Removed, { agent })
        .pipe(Effect.asVoid, Effect.catchCause(() => Effect.void))

    yield* tools
      .register({
        [name]: Tool.make({
          description:
            "Your coordination task board — what you and your team are each working on, and how to say " +
            "what you are on. `list` shows the officers under one supervisor (default: your superior) and " +
            "the supervisor itself, each with their task. `set` declares or updates YOUR task with a one " +
            "to three word `title` plus the task itself; `clear` removes it. `assign` sets or clears a " +
            "DIRECT report's task, and they are told in their own chat. Keep your task a short, current " +
            "line: it is re-read after every compaction, it appears beside you in your team's prompts, " +
            "and the operator sees it on the Tasks board while your title names it on the officers list. " +
            "A task that no longer describes your work is worse than none.",
          input: Input,
          output: Output,
          structured: Output,
          toStructuredOutput: ({ output }) => ({ ok: output.ok, message: output.message }),
          toModelOutput: ({ output }) => toModelOutput(output),
          execute: (input, context) =>
            Effect.gen(function* () {
              const selfID = String(context.agent ?? "")
              const roster = yield* agents.all()
              const self = roster.find((agent) => String(agent.id) === selfID)
              if (self === undefined || !AgentV2.isColleague(self) || AgentV2.kindOf(self) !== "agent")
                return yield* new ToolFailure({ message: "Only an officer has a coordination task." })

              if (input.op === "list") {
                const configured = AgentV2.resolveSuperior(selfID, self.superior, roster, { includePaused: true })
                const explicit = input.supervisor?.trim()
                const anchor =
                  explicit !== undefined && explicit.length > 0
                    ? AgentV2.idOf(roster, explicit)
                    : configured !== undefined && AgentV2.kindOf(configured) === "agent"
                      ? String(configured.id)
                      : selfID
                const known = roster.find((agent) => String(agent.id) === anchor)
                if (known === undefined)
                  return yield* new ToolFailure({
                    message: `No officer called "${explicit ?? anchor}" — call \`colleague list\` to see who works here.`,
                  })
                const rows = Coordination.supervisorBoard(roster, new Map(), anchor)
                const tasks = yield* Coordination.taskMap(
                  db,
                  rows.map((row) => row.agent),
                )
                return {
                  ok: true,
                  message: Coordination.format(Coordination.supervisorBoard(roster, tasks, anchor), selfID),
                } satisfies Output
              }

              if (input.op === "set" || input.op === "clear") {
                if (input.op === "set") {
                  const title = yield* checkTitle(input.title)
                  const task = yield* checkTask(input.task)
                  yield* Coordination.put(db, selfID, Coordination.detailOf(title, task))
                  yield* notifySet(selfID, title, task)
                  const note = yield* announce(
                    context.sessionID,
                    selfID,
                    self,
                    `set their task: ${title} — ${task}`,
                  )
                  return {
                    ok: true,
                    message:
                      `Task set: "${title}" — "${task}". It is on the team board now, and your system ` +
                      `prompt will carry it after your next compaction.${note}`,
                  } satisfies Output
                }
                yield* Coordination.remove(db, selfID)
                yield* notifyCleared(selfID)
                const note = yield* announce(context.sessionID, selfID, self, "cleared their task")
                return {
                  ok: true,
                  message:
                    `Task cleared — it will read "none set yet" in your system prompt after your next ` +
                    `compaction.${note}`,
                } satisfies Output
              }

              const target = AgentV2.idOf(roster, input.officer)
              if (target.length === 0)
                return yield* new ToolFailure({ message: "Name the direct report whose task you are setting." })
              if (target === selfID)
                return yield* new ToolFailure({
                  message: "That is you — use `set` for your own task.",
                })
              const report = AgentV2.directReports(selfID, roster).find((agent) => String(agent.id) === target)
              if (report === undefined)
                return yield* new ToolFailure({
                  message:
                    `"${input.officer.trim()}" does not report to you, so their task is not yours to set. Call \`list\` ` +
                    `to see your team.`,
                })
              const task = input.task.trim()
              if (task.length === 0) {
                yield* Coordination.remove(db, target)
                yield* notifyCleared(target)
                const outcome = yield* handoff
                  .deliver({
                    from: context.sessionID,
                    colleague: target,
                    message: `Your coordination task was cleared by ${actorName(self, selfID)} (your superior).`,
                  })
                  .pipe(Effect.catchCause(() => Effect.succeed(undefined)))
                return {
                  ok: true,
                  message:
                    `Cleared the task of ${actorName(report, target)}.` +
                    (outcome?.delivered === true
                      ? " They have been told in their own chat."
                      : " They could not be reached right now — the board still shows it cleared."),
                } satisfies Output
              }
              const title = yield* checkTitle(input.title)
              if (task.length > Coordination.TASK_MAX)
                return yield* new ToolFailure({ message: Coordination.taskTooLongNotice(task.length) })
              yield* Coordination.put(db, target, Coordination.detailOf(title, task))
              yield* notifySet(target, title, task)
              const outcome = yield* handoff
                .deliver({
                  from: context.sessionID,
                  colleague: target,
                  message:
                    `Your coordination task was set by ${actorName(self, selfID)} (your superior): ` +
                    `${title} — ${task}`,
                })
                .pipe(Effect.catchCause(() => Effect.succeed(undefined)))
              return {
                ok: true,
                message:
                  `Set ${actorName(report, target)}'s task: ${title} — ${task}.` +
                  (outcome?.delivered === true
                    ? " They have been told in their own chat."
                    : " They could not be reached right now — the board still shows it."),
              } satisfies Output
            }).pipe(
              Effect.mapError((error) => {
                if (error instanceof ToolFailure) return error
                return new ToolFailure({ message: "Could not update the coordination board." })
              }),
            ),
        }),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/coordination",
  layer,
  deps: [ToolRegistry.node, Database.node, AgentV2.node, ColleagueHandoff.node, EventV2.node],
})
