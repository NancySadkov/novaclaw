import { randomUUID } from "node:crypto"
import { Effect } from "effect"
import { AgentV2 } from "../agent"
import type { Database } from "../database/database"
import type { SessionV2 } from "../session"
import { SessionMessage } from "../session/message"
import { RosterChat } from "../session/roster-chat"
import { SessionSchema } from "../session/schema"
import type { TemplateView } from "./service"
import type * as TrainStore from "./store"

export interface Request {
  readonly model?: string
  readonly agentName?: string
  readonly stored?: TrainStore.Stored
  readonly templates: readonly TemplateView[]
}

export const text = (request: Request): string => {
  const pipeline = request.stored?.pipeline
  const health = request.stored?.health
  const forWhom = request.agentName === undefined ? "" : ` I want ${request.agentName} to sleep-train on it.`
  if (pipeline !== undefined)
    return [
      `Please bring the training pipeline of ${pipeline.model} back to life.${forWhom}`,
      health === undefined
        ? "It has never been checked."
        : `Its last check (${new Date(health.checked).toISOString().slice(0, 16).replace("T", " ")} UTC) says it is ${health.alive ? "ready" : "not ready"}:\n${health.detail}`,
      pipeline.setup === "" ? "" : `What the GPU box needs:\n${pipeline.setup}`,
      "Use the train tool: pipeline_get to read it, pipeline_box install to copy its files onto the box, pipeline_check to see what is still missing. " +
        "Fix the box over ssh until pipeline_check says ready, then tell me.",
    ]
      .filter((part) => part !== "")
      .join("\n\n")
  return [
    `Please set up sleep training${request.model === undefined ? "" : ` on ${request.model}`}: make ${request.model === undefined ? "a model" : "it"} trainable.${forWhom}`,
    `Built-in pipeline templates: ${request.templates.map((item) => `${item.id} (${item.title})`).join(", ") || "none"}.`,
    ...request.templates.map((item) => `What ${item.id} needs on the GPU box:\n${item.setup}`),
    "Ask me which model and GPU box to use if you cannot tell. Then use the train tool: pipeline_discover on the box's ssh host first " +
      "(it may already carry a pipeline), otherwise pipeline_from_template; then pipeline_box install and pipeline_check, " +
      "and fix the box over ssh until the check says ready. Tell me when the model is trainable.",
  ].join("\n\n")
}

export type Outcome = "sent" | "no-nova"

export const send = (
  deps: { readonly db: Database.Interface["db"]; readonly sessions: Pick<SessionV2.Interface, "prompt"> },
  request: Request,
): Effect.Effect<Outcome> =>
  Effect.gen(function* () {
    const chat = yield* RosterChat.chatFor(deps.db, AgentV2.NOVA_ID)
    if (chat === undefined) return "no-nova" as Outcome
    return yield* deps.sessions
      .prompt({
        id: SessionMessage.ID.make(`msg_${randomUUID().replace(/-/g, "")}`),
        sessionID: SessionSchema.ID.make(chat.id),
        prompt: { text: text(request) },
        delivery: "queue",
      })
      .pipe(
        Effect.as("sent" as Outcome),
        Effect.catch(() => Effect.succeed("no-nova" as Outcome)),
      )
  })
