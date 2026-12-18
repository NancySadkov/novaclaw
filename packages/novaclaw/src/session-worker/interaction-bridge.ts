export * as SessionWorkerInteractionBridge from "./interaction-bridge"

import { Cause, Effect, Exit, Schema } from "effect"
import { Access } from "@novaclaw/core/access"
import { ColleagueHandoff } from "@novaclaw/core/session/colleague-handoff"
import { SessionWorkerProtocol } from "@novaclaw/core/session/execution/worker-protocol"
import type { SessionExecutionAttempt } from "@novaclaw/core/session/execution-attempt"
import { WorkProjects } from "@novaclaw/core/work-project/store"

export type Request = Extract<
  SessionWorkerProtocol.WorkerMessage,
  { readonly type: "access-check" | "colleague-request" | "project-request" }
>
export type Reply = Extract<
  SessionWorkerProtocol.HostMessage,
  { readonly type: "access-result" | "colleague-result" | "project-result" }
>

const identity = (message: Request) => ({
  version: SessionWorkerProtocol.VERSION,
  sessionID: message.sessionID,
  attemptID: message.attemptID,
  generation: message.generation,
  requestID: message.requestID,
})

export const handle = Effect.fn("SessionWorkerInteractionBridge.handle")(function* (input: {
  readonly access: Access.Interface
  readonly colleague: ColleagueHandoff.Interface
  readonly projects?: WorkProjects.Interface
  readonly projectActor?: () => Effect.Effect<string | undefined>
  readonly lease: SessionExecutionAttempt.Lease
  readonly message: Request
}) {
  const reject = () =>
    input.message.type === "project-request"
      ? ({ ...identity(input.message), type: "project-result" as const, outcome: "rejected" as const } as Reply)
      : input.message.type === "colleague-request"
        ? ({ ...identity(input.message), type: "colleague-result" as const, outcome: "rejected" as const } as Reply)
        : ({
            ...identity(input.message),
            type: "access-result" as const,
            outcome: "rejected" as const,
          } as Reply)
  if (!SessionWorkerProtocol.owns(input.lease, input.message)) return reject()
  if (input.message.type === "project-request") {
    if (!input.projects || !input.projectActor) return reject()
    const actor = yield* input.projectActor()
    if (!actor)
      return {
        ...identity(input.message),
        type: "project-result" as const,
        outcome: "refused" as const,
        reason: "This session no longer has a project officer.",
      }
    return yield* input.projects.execute(input.message.input, actor).pipe(
      Effect.map((snapshot) => ({
        ...identity(input.message),
        type: "project-result" as const,
        outcome: "ok" as const,
        snapshot,
      })),
      Effect.catch((error) =>
        Effect.succeed({
          ...identity(input.message),
          type: "project-result" as const,
          outcome: "refused" as const,
          reason: error.message,
        }),
      ),
    )
  }

  if (input.message.type === "colleague-request") {
    const request = input.message.input
    if (request.op === "hire") {
      const hired = yield* input.colleague
        .hire({
          title: request.title,
          brief: request.brief,
          bySession: input.lease.sessionID,
        })
        .pipe(Effect.exit)
      if (!Exit.isSuccess(hired)) return reject()
      if ("refused" in hired.value)
        return {
          ...identity(input.message),
          type: "colleague-result" as const,
          outcome: "hire-refused" as const,
          reason: hired.value.refused,
        }
      return {
        ...identity(input.message),
        type: "colleague-result" as const,
        outcome: "hired" as const,
        hiredID: hired.value.id,
        hiredName: hired.value.name,
      }
    }
    if (request.op === "retire") {
      const retired = yield* input.colleague.retire(request.colleague).pipe(Effect.exit)
      if (!Exit.isSuccess(retired)) return reject()
      return { ...identity(input.message), type: "colleague-result" as const, outcome: "retired" as const }
    }
    if (request.op === "set_superior") {
      const organized = yield* input.colleague
        .setSuperior({ colleague: request.colleague, superior: request.superior, bySession: input.lease.sessionID })
        .pipe(Effect.exit)
      if (!Exit.isSuccess(organized)) return reject()
      return {
        ...identity(input.message),
        type: "colleague-result" as const,
        outcome: organized.value ? ("organized" as const) : ("organization-refused" as const),
      }
    }
    if (request.op === "prompt") {
      const prompted = yield* input.colleague
        .promptAsOperator({ from: input.lease.sessionID, colleague: request.colleague, message: request.message })
        .pipe(Effect.exit)
      if (!Exit.isSuccess(prompted)) return reject()
      if ("refused" in prompted.value)
        return {
          ...identity(input.message),
          type: "colleague-result" as const,
          outcome: "refused" as const,
          reason: prompted.value.refused,
        }
      return {
        ...identity(input.message),
        type: "colleague-result" as const,
        outcome: "prompted" as const,
        recipient: prompted.value.recipient,
        chatID: prompted.value.chatID,
        started: prompted.value.started,
      }
    }
    if (request.op === "ask_group") {
      const group = yield* input.colleague
        .deliverGroup({ from: input.lease.sessionID, colleagues: request.colleagues, message: request.message })
        .pipe(Effect.exit)
      if (!Exit.isSuccess(group)) return reject()
      if (group.value.refused !== undefined)
        return {
          ...identity(input.message),
          type: "colleague-result" as const,
          outcome: "refused" as const,
          reason: group.value.refused,
        }
      return {
        ...identity(input.message),
        type: "colleague-result" as const,
        outcome: "group-delivered" as const,
        delivered: group.value.delivered,
        missing: group.value.missing,
        started: group.value.started,
        ...(group.value.conversation === undefined ? {} : { conversation: group.value.conversation }),
      }
    }
    const delivered = yield* input.colleague
      .deliver({ from: input.lease.sessionID, colleague: request.colleague, message: request.message })
      .pipe(Effect.exit)
    if (!Exit.isSuccess(delivered)) return reject()
    if (delivered.value.delivered)
      return {
        ...identity(input.message),
        type: "colleague-result" as const,
        outcome: "delivered" as const,
        started: delivered.value.started,
        human: delivered.value.human,
        recipient: delivered.value.recipient,
        redirected: delivered.value.redirected,
        deferred: delivered.value.deferred,
      }
    if (delivered.value.refused !== undefined)
      return {
        ...identity(input.message),
        type: "colleague-result" as const,
        outcome: "refused" as const,
        reason: delivered.value.refused,
      }
    return reject()
  }

  if (input.message.input.sessionID !== input.lease.sessionID) return reject()

  let request: Access.Request
  try {
    request = Schema.decodeUnknownSync(Access.Request)(input.message.input)
  } catch {
    return { ...identity(input.message), type: "access-result" as const, outcome: "rejected" as const }
  }
  if (input.message.folders === true) {
    const open = yield* input.access.folders(input.lease.sessionID, request.agent).pipe(Effect.exit)
    if (Exit.isSuccess(open))
      return { ...identity(input.message), type: "access-result" as const, outcome: "allowed" as const, folders: open.value }
    return { ...identity(input.message), type: "access-result" as const, outcome: "session-missing" as const }
  }
  const result = yield* input.access.check({ ...request, sessionID: input.lease.sessionID }).pipe(Effect.exit)
  if (Exit.isSuccess(result))
    return { ...identity(input.message), type: "access-result" as const, outcome: "allowed" as const }
  const error = Cause.squash(result.cause)
  if (error instanceof Access.DeniedError)
    return {
      ...identity(input.message),
      type: "access-result" as const,
      outcome: "denied" as const,
      denial: { need: error.need, subjects: error.subjects, reason: error.reason, folders: error.folders },
    }
  if (typeof error === "object" && error !== null && "_tag" in error && error._tag === "Session.NotFoundError")
    return { ...identity(input.message), type: "access-result" as const, outcome: "session-missing" as const }
  return { ...identity(input.message), type: "access-result" as const, outcome: "rejected" as const }
})
