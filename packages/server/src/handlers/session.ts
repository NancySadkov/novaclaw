import { Location } from "@novaclaw/core/location"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionMessage } from "@novaclaw/core/session/message"
import { NamedError } from "@novaclaw/core/util/error"
import { SessionInput } from "@novaclaw/core/session/input"
import { Database } from "@novaclaw/core/database/database"
import { SessionComponentRegistry } from "@novaclaw/core/session/component-registry"
import { SessionLocationRecovery } from "@novaclaw/core/session/location-recovery"
import { SessionTags } from "@novaclaw/core/session/tags"
import { SessionPresence } from "@novaclaw/core/session/presence"
import { Config } from "@novaclaw/core/config"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { AgentV2 } from "@novaclaw/core/agent"
import { AgentWorkspace } from "@novaclaw/core/agent/workspace"
import { Scratch } from "@novaclaw/core/scratch"
import { ModelV2 } from "@novaclaw/core/model"
import { ProviderV2 } from "@novaclaw/core/provider"
import { DateTime, Effect, Layer, Schema, Stream } from "effect"
import { HttpApiBuilder, HttpApiSchema } from "effect/unstable/httpapi"
import { SessionCatalogApi, SessionControlApi, SessionObservationApi, SessionRuntimeApi } from "../handler-api-session"
import { handlerLayer } from "../handler-api"
import { SessionHistoryResponse, SessionsCursor } from "@novaclaw/protocol/groups/session"
import {
  ConflictError,
  InvalidCursorError,
  InvalidRequestError,
  MessageNotFoundError,
  ServiceUnavailableError,
  SessionNotFoundError,
  UnknownError,
} from "@novaclaw/protocol/errors"
import { AbsolutePath } from "@novaclaw/core/schema"
import { Log } from "@novaclaw/schema/log"
import { SessionExecutionAttempt } from "@novaclaw/core/session/execution-attempt"
import { SessionReceipt } from "@novaclaw/core/session/receipt"
import { SessionExecution } from "@novaclaw/core/session/execution"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { SessionRead } from "@novaclaw/core/session/read"
import { SessionEffectiveConfig } from "@novaclaw/core/session/effective-config"
import { StopMark } from "@novaclaw/core/session/stop-mark"
import { EventV2 } from "@novaclaw/core/event"
import { Reaction } from "@novaclaw/core/reaction"
import { VoiceHold } from "@novaclaw/core/session/voice-hold"
import { Senses } from "@novaclaw/core/visceral/senses"
import { Restraint } from "@novaclaw/core/visceral/restraint"
import { SessionVisceral } from "@novaclaw/schema/session-visceral"
import { OperatorBlock } from "@novaclaw/core/visceral/operator-block"
import { Touch } from "@novaclaw/core/visceral/touch"
import { TouchKinds } from "@novaclaw/core/visceral/touch-kinds"
import { AffectRun } from "@novaclaw/core/affect/run"
import { AffectStore } from "@novaclaw/core/affect/store"
import { AffectEngine } from "@novaclaw/core/affect/engine"
import { AffectAppraisal } from "@novaclaw/core/affect/appraisal"
import { AffectSensitivity } from "@novaclaw/core/affect/sensitivity"
import { AffectFace } from "@novaclaw/core/affect/face"
import { Emotion } from "@novaclaw/core/emotion"
import { NovaGarb } from "@novaclaw/core/novagarb/service"
import { SettingsConfigStore } from "@novaclaw/core/settings-config-store"
import { Visceral } from "@novaclaw/core/visceral"
import { Operator } from "@novaclaw/core/operator"
import { SessionMessageRead } from "@novaclaw/core/session/message-read"
import { ConversationExport } from "@novaclaw/core/train/conversation-export"
import { TokenTrace } from "@novaclaw/core/token-trace/token-trace"
import { ItemStatistics } from "@novaclaw/core/item-statistics/item-statistics"
import { Steering } from "@novaclaw/core/session/steering"
import { SessionEvent } from "@novaclaw/core/session/event"
import { resolveConfigView } from "./session-config"
import { BashJobs } from "@novaclaw/core/tool/bash-jobs"
import { OwnedRuntimeContext } from "@novaclaw/core/session/owned-runtime-context"
import { PromptCapture } from "@novaclaw/core/session/prompt-capture"
import { ContextManager } from "@novaclaw/core/session/context-manager"
import { SessionPortability } from "@novaclaw/core/session/portability"

const decodeImported = Schema.decodeUnknownEffect(SessionMessage.Message)
const DefaultSessionsLimit = 50
const DefaultSessionHistoryLimit = 50

const SessionCatalogHandler = handlerLayer(
  HttpApiBuilder.group(SessionCatalogApi, "server.session.catalog", (handlers) =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const events = yield* EventV2.Service
      const tags = yield* SessionTags.Service
      const attempts = yield* SessionExecutionAttempt.Service
      const receipts = yield* SessionReceipt.Service
      const presence = yield* SessionPresence.Service
      const execution = yield* SessionExecution.Service
      const effective = yield* SessionEffectiveConfig.Service
      const components = yield* SessionComponentRegistry.Service

      return (
        handlers
          .handle(
            "session.tags.set",
            Effect.fn(function* (ctx) {
              yield* tags.set(ctx.params.sessionID, ctx.payload.tags)
              return HttpApiSchema.NoContent.make()
            }),
          )
          .handle(
            "session.tags.all",
            Effect.fn(function* () {
              return { data: yield* tags.all() }
            }),
          )
          .handle(
            "session.list",
            Effect.fn(function* (ctx) {
              const query =
                ctx.query.cursor !== undefined
                  ? yield* SessionsCursor.parse(ctx.query.cursor).pipe(
                      Effect.mapError(() => new InvalidCursorError({ message: "Invalid cursor" })),
                    )
                  : ctx.query
              const listed = yield* session.list({
                ...query,
                workspaceID: query.workspace,
                limit: ctx.query.limit ?? DefaultSessionsLimit,
              })
              const sessions = yield* Effect.forEach(
                listed,
                (item) =>
                  effective.resolve(item.id).pipe(
                    Effect.map((config) => ({
                      ...item,
                      ...(config.agent === undefined ? {} : { agent: AgentV2.ID.make(config.agent) }),
                      ...(config.model === undefined
                        ? {}
                        : {
                            model: ModelV2.Ref.make({
                              providerID: ProviderV2.ID.make(config.model.providerID),
                              id: ModelV2.ID.make(config.model.id),
                              ...(config.model.variant === undefined
                                ? {}
                                : { variant: ModelV2.VariantID.make(config.model.variant) }),
                            }),
                          }),
                    })),
                  ),
                { concurrency: 4 },
              )
              const first = sessions[0]
              const last = sessions.at(-1)
              return {
                data: sessions,
                cursor: {
                  previous: first
                    ? SessionsCursor.make({
                        ...query,
                        anchor: {
                          id: first.id,
                          time: DateTime.toEpochMillis(first.time.created),
                          direction: "previous",
                        },
                      })
                    : undefined,
                  next: last
                    ? SessionsCursor.make({
                        ...query,
                        anchor: {
                          id: last.id,
                          time: DateTime.toEpochMillis(last.time.created),
                          direction: "next",
                        },
                      })
                    : undefined,
                },
              }
            }),
          )
          .handle(
            "session.create",
            Effect.fn(function* (ctx) {
              return {
                data: yield* createWithOwner(session, {
                  id: ctx.payload.id,
                  parentID: ctx.payload.parentID,
                  agent: ctx.payload.agent,
                  model: ctx.payload.model,
                  device: ctx.payload.device,
                  controlBinding: ctx.payload.controlBinding,
                  type: ctx.payload.type,
                  priority: ctx.payload.priority,
                  responder: ctx.payload.responder,
                  title: ctx.payload.title,
                  strict: ctx.payload.strict,
                  quality: ctx.payload.quality,
                  affective: ctx.payload.affective,
                  thinkingBudget: ctx.payload.thinkingBudget,
                  surgicalEdits: ctx.payload.surgicalEdits,
                  safeMode: ctx.payload.safeMode,
                  contextBudget: ctx.payload.contextBudget,
                  shortChat: ctx.payload.shortChat,
                  location: ctx.payload.location ?? (yield* agentLocation(ctx.payload.agent)),
                }),
              }
            }),
          )
          .handle(
            "session.import",
            Effect.fn(function* (ctx) {
              const parsed = yield* Effect.try({
                try: () => SessionPortability.parse(ctx.payload.data),
                catch: (cause) =>
                  new InvalidRequestError({ message: cause instanceof Error ? cause.message : String(cause) }),
              })
              const agent = AgentV2.ID.make(ctx.payload.agent ?? "build")
              const created = yield* createWithOwner(session, {
                agent,
                title: ctx.payload.title ?? parsed.title ?? "Imported session",
                archived: true,
                location:
                  ctx.payload.directory === undefined
                    ? yield* agentLocation(String(agent))
                    : Location.Ref.make({ directory: AbsolutePath.make(ctx.payload.directory) }),
              })
              const timestamp = yield* DateTime.now
              let imported = 0
              let unreadable = 0
              for (const raw of parsed.messages) {
                const message = yield* decodeImported({ ...(raw as object), id: SessionMessage.ID.create() }).pipe(
                  Effect.orElseSucceed(() => undefined),
                )
                if (message === undefined) {
                  unreadable += 1
                  continue
                }
                yield* events.publish(
                  SessionEvent.MessageRecorded,
                  { sessionID: created.id, timestamp, message },
                  { location: created.location },
                )
                imported += 1
              }
              return { data: { sessionID: created.id, imported, skipped: parsed.skipped + unreadable } }
            }),
          )
          .handle(
            "session.presence.report",
            Effect.fn(function* (ctx) {
              const { viewerID, kind, label, writing, action } = ctx.payload
              if (action === "claim") return { data: yield* presence.claim(ctx.params.sessionID, viewerID) }
              if (action === "detach") return { data: yield* presence.detach(ctx.params.sessionID, viewerID) }
              return {
                data: yield* presence.report(ctx.params.sessionID, {
                  viewerID,
                  kind,
                  label,
                  ...(writing === undefined ? {} : { writing }),
                }),
              }
            }),
          )
          .handle(
            "session.presence.all",
            Effect.fn(function* () {
              return { data: yield* presence.all() }
            }),
          )
          .handle(
            "session.active",
            Effect.fn(function* () {
              return {
                data: Object.fromEntries(
                  Array.from(yield* session.active, (sessionID) => [sessionID, { type: "running" as const }]),
                ),
              }
            }),
          )
          .handle(
            "session.execution.list",
            Effect.fn(function* (ctx) {
              const withStopping = (found: SessionExecutionAttempt.Info) =>
                Effect.map(execution.stopping(found.sessionID), (stopping) => ({ ...found, stopping }))
              if (ctx.query.sessionID !== undefined) {
                const found = yield* attempts.get(ctx.query.sessionID)
                return { data: found === undefined ? [] : [yield* withStopping(found)] }
              }
              const rows = yield* attempts.list()
              return {
                data: yield* Effect.forEach(rows, withStopping, { concurrency: "unbounded" }),
              }
            }),
          )
          .handle(
            "session.receipt",
            Effect.fn(function* (ctx) {
              const found = yield* receipts.forSession(ctx.params.sessionID)
              if (!found)
                return yield* new SessionNotFoundError({
                  sessionID: ctx.params.sessionID,
                  message: `No attempt has run for session ${ctx.params.sessionID}, so there is no receipt`,
                })
              return { data: found }
            }),
          )
          .handle(
            "session.get",
            Effect.fn(function* (ctx) {
              return {
                data: yield* session.get(ctx.params.sessionID).pipe(
                  Effect.catchTag(
                    "Session.NotFoundError",
                    (error) =>
                      new SessionNotFoundError({
                        sessionID: error.sessionID,
                        message: `Session not found: ${error.sessionID}`,
                      }),
                  ),
                ),
              }
            }),
          )
          .handle(
            "session.diff",
            Effect.fn(function* (ctx) {
              const { db } = yield* Database.Service
              const data = yield* SessionRead.diff(db, ctx.params.sessionID)
              if (!data)
                return yield* new SessionNotFoundError({
                  sessionID: ctx.params.sessionID,
                  message: `Session not found: ${ctx.params.sessionID}`,
                })
              return { data }
            }),
          )
          // v0.2.0 batch 4.4 — the resolved-config view. See `./session-config.ts` for why the shape is
          // generated from `SESSION_CONFIG_FIELDS` rather than written out here.
          .handle(
            "session.config",
            Effect.fn(function* (ctx) {
              yield* session.get(ctx.params.sessionID).pipe(
                Effect.catchTag(
                  "Session.NotFoundError",
                  (error) =>
                    new SessionNotFoundError({
                      sessionID: error.sessionID,
                      message: `Session not found: ${error.sessionID}`,
                    }),
                ),
              )
              const layer = yield* effective.resolution(ctx.params.sessionID)
              return {
                data: yield* resolveConfigView(
                  ctx.params.sessionID,
                  (id) =>
                    session
                      .get(id as SessionSchema.ID)
                      .pipe(Effect.catchTag("Session.NotFoundError", () => Effect.succeed(undefined))),
                  {
                    defaults: layer.defaults,
                    ...(layer.agent === undefined ? {} : { agent: layer.agent }),
                    // 🗑️ A `project` layer used to ride here — the folder's `novaclaw.json`, named so
                    // the config surface could say "set by this folder's project file" instead of
                    // blaming the instance. It went with the mechanism (owner, 2026-09-16), and with
                    // it the last consumer of `Resolution.project`: the field is gone from the type
                    // rather than left permanently undefined, so nothing can quietly read it again.
                  },
                ),
              }
            }),
          )
          // V1-nuke A0: native twins of the last live bare-/session operations. Same core ops the V1
          // handlers routed to; the wire shape is the native Session.Info.
          .handle(
            "session.children",
            Effect.fn(function* (ctx) {
              return {
                data: yield* session.children(ctx.params.sessionID).pipe(
                  Effect.catchTag(
                    "Session.NotFoundError",
                    (error) =>
                      new SessionNotFoundError({
                        sessionID: error.sessionID,
                        message: `Session not found: ${error.sessionID}`,
                      }),
                  ),
                ),
              }
            }),
          )
          .handle(
            "session.update",
            Effect.fn(function* (ctx) {
              const notFound = (error: { sessionID: string }) =>
                Effect.fail(
                  new SessionNotFoundError({
                    sessionID: error.sessionID,
                    message: `Session not found: ${error.sessionID}`,
                  }),
                )
              if (ctx.payload.device !== undefined)
                yield* session
                  .get(ctx.params.sessionID)
                  .pipe(Effect.catchTag("Session.NotFoundError", (error) => notFound(error)))
              if (ctx.payload.title !== undefined)
                yield* session
                  .setTitle({ sessionID: ctx.params.sessionID, title: ctx.payload.title })
                  .pipe(Effect.catchTag("Session.NotFoundError", (error) => notFound(error)))
              if (ctx.payload.metadata !== undefined)
                yield* session
                  .setMetadata({ sessionID: ctx.params.sessionID, metadata: ctx.payload.metadata })
                  .pipe(Effect.catchTag("Session.NotFoundError", (error) => notFound(error)))
              if (ctx.payload.archived !== undefined)
                if (ctx.payload.archived === null) {
                  const current = yield* session
                    .get(ctx.params.sessionID)
                    .pipe(Effect.catchTag("Session.NotFoundError", notFound))
                  const agent = current.agent
                  if (agent === undefined || AgentV2.POSTURE_IDS.has(agent))
                    return yield* new InvalidRequestError({
                      message: "Only an officer's canonical chat can be restored.",
                      kind: "session_restore_unavailable",
                    })
                  const officer = yield* AgentV2.Service.use((service) => service.get(agent))
                  if (officer === undefined)
                    return yield* new InvalidRequestError({
                      message: `Cannot restore ${ctx.params.sessionID}: officer ${agent} is retired.`,
                      kind: "session_restore_unavailable",
                    })
                  yield* session.restore({ sessionID: ctx.params.sessionID, agent }).pipe(
                    Effect.catchTag("Session.NotFoundError", notFound),
                    Effect.catchTag("Session.RestoreUnavailableError", (error) =>
                      Effect.fail(
                        new InvalidRequestError({
                          message: error.reason,
                          kind: "session_restore_unavailable",
                        }),
                      ),
                    ),
                  )
                } else
                  yield* session
                    .setArchived({ sessionID: ctx.params.sessionID, time: ctx.payload.archived })
                    .pipe(Effect.catchTag("Session.NotFoundError", (error) => notFound(error)))
              if (ctx.payload.device === null)
                yield* components.remove({ sessionID: ctx.params.sessionID, kind: "device" }).pipe(
                  Effect.mapError(
                    (error) =>
                      new InvalidRequestError({
                        message: `Could not update this chat's Device pin: ${error.message}`,
                      }),
                  ),
                )
              else if (ctx.payload.device !== undefined)
                yield* components
                  .put({ sessionID: ctx.params.sessionID, kind: "device", value: ctx.payload.device })
                  .pipe(
                    Effect.mapError(
                      (error) =>
                        new InvalidRequestError({
                          message: `Could not update this chat's Device pin: ${error.message}`,
                        }),
                    ),
                  )
              return {
                data: yield* session
                  .get(ctx.params.sessionID)
                  .pipe(Effect.catchTag("Session.NotFoundError", (error) => notFound(error))),
              }
            }),
          )
          .handle(
            "session.remove",
            Effect.fn(function* (ctx) {
              yield* session.remove(ctx.params.sessionID).pipe(
                Effect.catchTag(
                  "Session.NotFoundError",
                  (error) =>
                    new SessionNotFoundError({
                      sessionID: error.sessionID,
                      message: `Session not found: ${error.sessionID}`,
                    }),
                ),
              )
              return HttpApiSchema.NoContent.make()
            }),
          )
          .handle(
            "session.fork",
            Effect.fn(function* (ctx) {
              return {
                data: yield* session
                  .fork({
                    sessionID: ctx.params.sessionID,
                    messageID: ctx.query.messageID,
                  })
                  .pipe(
                    Effect.catchTag(
                      "Session.NotFoundError",
                      (error) =>
                        new SessionNotFoundError({
                          sessionID: error.sessionID,
                          message: `Session not found: ${error.sessionID}`,
                        }),
                    ),
                    Effect.catchTag(
                      "Session.MessageNotFoundError",
                      (error) =>
                        new MessageNotFoundError({
                          sessionID: ctx.params.sessionID,
                          messageID: error.messageID,
                          message: `Message not found: ${error.messageID}`,
                        }),
                    ),
                    Effect.catchTag("Session.MessageDecodeError", (error) => Effect.die(error)),
                  ),
              }
            }),
          )
      )
    }),
  ),
)

const SessionControlHandler = handlerLayer(
  HttpApiBuilder.group(SessionControlApi, "server.session.control", (handlers) =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service

      return handlers
        .handle(
          "session.pending",
          Effect.fn(function* (ctx) {
            const { db } = yield* Database.Service
            const rows = yield* SessionInput.listPending(db, ctx.params.sessionID)
            return {
              data: rows.map((row) => ({
                id: row.id,
                text: row.prompt.text,
                delivery: row.delivery,
                editable: !row.prompt.files?.length && !row.prompt.agents?.length,
                timeCreated: row.timeCreated,
                origin: row.prompt.origin,
              })),
            }
          }),
        )
        .handle(
          "session.cancelPending",
          Effect.fn(function* (ctx) {
            return {
              data: yield* session
                .cancelPrompt({
                  sessionID: ctx.params.sessionID,
                  messageID: ctx.params.messageID,
                })
                .pipe(
                  Effect.catchTag(
                    "Session.NotFoundError",
                    (error) =>
                      new SessionNotFoundError({
                        sessionID: error.sessionID,
                        message: `Session not found: ${error.sessionID}`,
                      }),
                  ),
                ),
            }
          }),
        )
        .handle(
          "session.todo",
          Effect.fn(function* (ctx) {
            return {
              data: yield* session.todos(ctx.params.sessionID).pipe(
                Effect.catchTag(
                  "Session.NotFoundError",
                  (error) =>
                    new SessionNotFoundError({
                      sessionID: error.sessionID,
                      message: `Session not found: ${error.sessionID}`,
                    }),
                ),
              ),
            }
          }),
        )
        .handle(
          "session.switchAgent",
          Effect.fn(function* (ctx) {
            yield* session.switchAgent({ sessionID: ctx.params.sessionID, agent: ctx.payload.agent }).pipe(
              Effect.catchTag("Session.NotFoundError", (error) =>
                Effect.fail(
                  new SessionNotFoundError({
                    sessionID: error.sessionID,
                    message: `Session not found: ${error.sessionID}`,
                  }),
                ),
              ),
              Effect.catchTag("Session.OperationUnavailableError", () =>
                Effect.fail(
                  new ConflictError({
                    message:
                      `${ctx.payload.agent} already has a chat. A colleague has exactly one, so this ` +
                      `session cannot be switched onto them — open their existing chat instead.`,
                    resource: `agent:${ctx.payload.agent}`,
                  }),
                ),
              ),
            )
            return HttpApiSchema.NoContent.make()
          }),
        )
        .handle(
          "session.switchModel",
          Effect.fn(function* (ctx) {
            yield* session.switchModel({ sessionID: ctx.params.sessionID, model: ctx.payload.model }).pipe(
              Effect.catchTag("Session.NotFoundError", (error) =>
                Effect.fail(
                  new SessionNotFoundError({
                    sessionID: error.sessionID,
                    message: `Session not found: ${error.sessionID}`,
                  }),
                ),
              ),
            )
            return HttpApiSchema.NoContent.make()
          }),
        )
        .handle(
          "session.switchResponder",
          Effect.fn(function* (ctx) {
            yield* session.switchResponder({ sessionID: ctx.params.sessionID, responder: ctx.payload.responder }).pipe(
              Effect.catchTag("Session.NotFoundError", (error) =>
                Effect.fail(
                  new SessionNotFoundError({
                    sessionID: error.sessionID,
                    message: `Session not found: ${error.sessionID}`,
                  }),
                ),
              ),
            )
            return HttpApiSchema.NoContent.make()
          }),
        )
        .handle(
          "session.switchStrict",
          Effect.fn(function* (ctx) {
            yield* session.switchStrict({ sessionID: ctx.params.sessionID, strict: ctx.payload.strict }).pipe(
              Effect.catchTag("Session.NotFoundError", (error) =>
                Effect.fail(
                  new SessionNotFoundError({
                    sessionID: error.sessionID,
                    message: `Session not found: ${error.sessionID}`,
                  }),
                ),
              ),
            )
            return HttpApiSchema.NoContent.make()
          }),
        )
        .handle(
          "session.switchFeature",
          Effect.fn(function* (ctx) {
            yield* session
              .switchFeature({
                sessionID: ctx.params.sessionID,
                feature: ctx.payload.feature,
                enabled: ctx.payload.enabled,
              })
              .pipe(
                Effect.catchTag("Session.NotFoundError", (error) =>
                  Effect.fail(
                    new SessionNotFoundError({
                      sessionID: error.sessionID,
                      message: `Session not found: ${error.sessionID}`,
                    }),
                  ),
                ),
              )
            return HttpApiSchema.NoContent.make()
          }),
        )
        .handle(
          "session.switchType",
          Effect.fn(function* (ctx) {
            yield* session.switchType({ sessionID: ctx.params.sessionID, type: ctx.payload.type }).pipe(
              Effect.catchTag("Session.NotFoundError", (error) =>
                Effect.fail(
                  new SessionNotFoundError({
                    sessionID: error.sessionID,
                    message: `Session not found: ${error.sessionID}`,
                  }),
                ),
              ),
            )
            return HttpApiSchema.NoContent.make()
          }),
        )
        .handle(
          "session.folder",
          Effect.fn(function* (ctx) {
            const info = yield* session.get(ctx.params.sessionID).pipe(
              Effect.catchTag(
                "Session.NotFoundError",
                (error) =>
                  new SessionNotFoundError({
                    sessionID: error.sessionID,
                    message: `Session not found: ${error.sessionID}`,
                  }),
              ),
            )
            const { db } = yield* Database.Service
            const missing = yield* SessionLocationRecovery.get(db, ctx.params.sessionID)
            return {
              data: {
                directory: info.location.directory,
                ...(missing === undefined ? {} : { missing }),
              },
            }
          }),
        )
        .handle(
          "session.repointFolder",
          Effect.fn(function* (ctx) {
            const components = yield* SessionComponentRegistry.Service
            yield* session.get(ctx.params.sessionID).pipe(
              Effect.catchTag(
                "Session.NotFoundError",
                (error) =>
                  new SessionNotFoundError({
                    sessionID: error.sessionID,
                    message: `Session not found: ${error.sessionID}`,
                  }),
              ),
            )
            yield* components
              .put({
                sessionID: ctx.params.sessionID,
                kind: "working_folder",
                value: ctx.payload.directory,
                system: true,
              })
              .pipe(
                Effect.catch((error: { readonly message?: string }) =>
                  Effect.fail(
                    new InvalidRequestError({
                      message: `Cannot point this session at ${ctx.payload.directory}: ${error.message ?? "rejected"}`,
                    }),
                  ),
                ),
              )
            return HttpApiSchema.NoContent.make()
          }),
        )
        .handle(
          "session.shell",
          Effect.fn(function* (ctx) {
            yield* session.shell({ sessionID: ctx.params.sessionID, command: ctx.payload.command }).pipe(
              Effect.catchTag("Session.NotFoundError", (error) =>
                Effect.fail(
                  new SessionNotFoundError({
                    sessionID: error.sessionID,
                    message: `Session not found: ${error.sessionID}`,
                  }),
                ),
              ),
              Effect.orDie,
            )
            return HttpApiSchema.NoContent.make()
          }),
        )
        .handle(
          "session.command",
          Effect.fn(function* (ctx) {
            if (ctx.payload.model !== undefined) {
              const [providerID, ...rest] = ctx.payload.model.split("/")
              const modelID = rest.join("/")
              if (!providerID || !modelID)
                return yield* new InvalidRequestError({ message: `Invalid model ref: ${ctx.payload.model}` })
              yield* session
                .switchModel({
                  sessionID: ctx.params.sessionID,
                  model: {
                    id: ModelV2.ID.make(modelID),
                    providerID: ProviderV2.ID.make(providerID),
                    ...(ctx.payload.variant ? { variant: ModelV2.VariantID.make(ctx.payload.variant) } : {}),
                  },
                })
                .pipe(Effect.orDie)
            }
            if (ctx.payload.agent !== undefined)
              yield* session
                .switchAgent({ sessionID: ctx.params.sessionID, agent: AgentV2.ID.make(ctx.payload.agent) })
                .pipe(Effect.orDie)
            yield* session
              .command({
                sessionID: ctx.params.sessionID,
                command: ctx.payload.command,
                arguments: ctx.payload.arguments,
                ...(ctx.payload.messageID ? { id: SessionMessage.ID.make(ctx.payload.messageID) } : {}),
              })
              .pipe(
                Effect.catchTag("Session.NotFoundError", (error) =>
                  Effect.fail(
                    new SessionNotFoundError({
                      sessionID: error.sessionID,
                      message: `Session not found: ${error.sessionID}`,
                    }),
                  ),
                ),
                Effect.catch((error: unknown) =>
                  Effect.fail(
                    error instanceof SessionNotFoundError ? error : new InvalidRequestError({ message: String(error) }),
                  ),
                ),
              )
            return HttpApiSchema.NoContent.make()
          }),
        )
    }),
  ),
)

const SessionRuntimeHandler = handlerLayer(
  HttpApiBuilder.group(SessionRuntimeApi, "server.session.runtime", (handlers) =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const agentConfigs = yield* AgentConfigStore.Service
      const { db } = yield* Database.Service

      const resumePausedOfficer = Effect.fn("SessionRuntimeHandler.resumePausedOfficer")(function* (
        sessionID: SessionSchema.ID,
      ) {
        yield* StopMark.clear(db, sessionID)
        const info = yield* session.get(sessionID).pipe(Effect.orElseSucceed(() => undefined))
        if (info === undefined || info.parentID !== undefined || info.agent === undefined) return
        const officerID = String(info.agent)
        const stored = yield* agentConfigs.agents()
        if (!AgentV2.effectivePausedFromStored(stored).has(officerID)) return
        const subtree = AgentV2.subtreeOf(officerID, AgentV2.rosterFromStored(stored))
        const patch = Schema.decodeUnknownSync(Config.Info)({
          agents: Object.fromEntries([...subtree].map((id) => [id, { disabled: false }])),
        })
        yield* ConfigStoreWrite.apply(patch, { writer: "operator" }).pipe(Effect.catchCause(() => Effect.void))
      })

      return handlers
        .handle(
          "session.prompt",
          Effect.fn(function* (ctx) {
            const target = yield* session.get(ctx.params.sessionID).pipe(Effect.orElseSucceed(() => undefined))
            const blockedUntil = target?.agent === undefined ? undefined : OperatorBlock.blockedUntil(String(target.agent), Date.now())
            if (blockedUntil !== undefined)
              return yield* Effect.fail(new ConflictError({ message: OperatorBlock.refusalOf(blockedUntil), resource: ctx.params.sessionID }))
            yield* resumePausedOfficer(ctx.params.sessionID)
            return {
              data: yield* session
                .prompt({
                  sessionID: ctx.params.sessionID,
                  id: ctx.payload.id,
                  prompt: ctx.payload.prompt,
                  delivery: ctx.payload.delivery,
                  resume: ctx.payload.resume,
                })
                .pipe(
                  Effect.catchTag("Session.NotFoundError", (error) =>
                    Effect.fail(
                      new SessionNotFoundError({
                        sessionID: error.sessionID,
                        message: `Session not found: ${error.sessionID}`,
                      }),
                    ),
                  ),
                  Effect.catchTag("Session.PromptConflictError", (error) =>
                    Effect.fail(
                      new ConflictError({
                        message: `Prompt message ID conflicts with an existing durable record: ${error.messageID}`,
                        resource: error.messageID,
                      }),
                    ),
                  ),
                  // ⚠️ There is no archived branch here any more, and its absence IS the fix. A prompt
                  // aimed at a filed chat is resolved by the kernel to the colleague's current chat
                  // (`resolveFiledChat`) and answered with the session that took it, so there is no
                  // refusal left for this handler to format. The user-facing sentence it used to build
                  // — *"This conversation has been filed and does not take new messages, and its
                  // colleague has no current chat."* — is unreachable by construction now: nothing
                  // produces the error it was built from.
                ),
            }
          }),
        )
        .handle(
          "session.compact",
          Effect.fn(function* (ctx) {
            yield* resumePausedOfficer(ctx.params.sessionID)
            yield* session.compact({ sessionID: ctx.params.sessionID }).pipe(
              Effect.catchTag("Session.NotFoundError", (error) =>
                Effect.fail(
                  new SessionNotFoundError({
                    sessionID: error.sessionID,
                    message: `Session not found: ${error.sessionID}`,
                  }),
                ),
              ),
              Effect.catchTag("Session.OperationUnavailableError", (error) =>
                Effect.fail(
                  new ServiceUnavailableError({
                    message: `Session ${error.operation} is not available yet`,
                    service: `session.${error.operation}`,
                  }),
                ),
              ),
            )
            return HttpApiSchema.NoContent.make()
          }),
        )
        .handle(
          "session.wait",
          Effect.fn(function* (ctx) {
            yield* session.wait(ctx.params.sessionID).pipe(
              Effect.catchTag("Session.NotFoundError", (error) =>
                Effect.fail(
                  new SessionNotFoundError({
                    sessionID: error.sessionID,
                    message: `Session not found: ${error.sessionID}`,
                  }),
                ),
              ),
              Effect.catchTag("Session.OperationUnavailableError", (error) =>
                Effect.fail(
                  new ServiceUnavailableError({
                    message: `Session ${error.operation} is not available yet`,
                    service: `session.${error.operation}`,
                  }),
                ),
              ),
            )
            return HttpApiSchema.NoContent.make()
          }),
        )
        .handle(
          "session.revert.stage",
          Effect.fn(function* (ctx) {
            return {
              data: yield* session.revert.stage({ ...ctx.params, ...ctx.payload }).pipe(
                Effect.catchTag(
                  "Session.NotFoundError",
                  (error) =>
                    new SessionNotFoundError({
                      sessionID: error.sessionID,
                      message: `Session not found: ${error.sessionID}`,
                    }),
                ),
                Effect.catchTag(
                  "Session.MessageNotFoundError",
                  (error) =>
                    new MessageNotFoundError({
                      sessionID: error.sessionID,
                      messageID: error.messageID,
                      message: `Message not found: ${error.messageID}`,
                    }),
                ),
                Effect.catchTag("Snapshot.Error", (error) => {
                  const ref = `err_${crypto.randomUUID().slice(0, 8)}`
                  return Log.event("session.revert.stage.failed", {
                    "session.id": ctx.params.sessionID,
                    "session.ref": ref,
                    "snapshot.operation": error.operation,
                    "snapshot.error": Log.fault(error),
                  }).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new UnknownError({
                          message: NamedError.internalMessage(
                            ref,
                            "NovaClaw could not prepare the requested session rollback.",
                          ),
                          ref,
                        }),
                      ),
                    ),
                  )
                }),
              ),
            }
          }),
        )
        .handle(
          "session.revert.clear",
          Effect.fn(function* (ctx) {
            yield* session.revert.clear(ctx.params.sessionID).pipe(
              Effect.catchTag(
                "Session.NotFoundError",
                (error) =>
                  new SessionNotFoundError({
                    sessionID: error.sessionID,
                    message: `Session not found: ${error.sessionID}`,
                  }),
              ),
              Effect.catchTag("Snapshot.Error", (error) => {
                const ref = `err_${crypto.randomUUID().slice(0, 8)}`
                return Log.event("session.revert.clear.failed", {
                  "session.id": ctx.params.sessionID,
                  "session.ref": ref,
                  "snapshot.operation": error.operation,
                  "snapshot.error": Log.fault(error),
                }).pipe(
                  Effect.andThen(
                    Effect.fail(
                      new UnknownError({
                        message: NamedError.internalMessage(
                          ref,
                          "NovaClaw could not clear the pending session rollback.",
                        ),
                        ref,
                      }),
                    ),
                  ),
                )
              }),
            )
            return HttpApiSchema.NoContent.make()
          }),
        )
        .handle(
          "session.revert.commit",
          Effect.fn(function* (ctx) {
            yield* session.revert.commit(ctx.params.sessionID).pipe(
              Effect.catchTag(
                "Session.NotFoundError",
                (error) =>
                  new SessionNotFoundError({
                    sessionID: error.sessionID,
                    message: `Session not found: ${error.sessionID}`,
                  }),
              ),
            )
            return HttpApiSchema.NoContent.make()
          }),
        )
    }),
  ),
)

const SessionObservationHandler = handlerLayer(
  HttpApiBuilder.group(SessionObservationApi, "server.session.observation", (handlers) =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const attempts = yield* SessionExecutionAttempt.Service
      const execution = yield* SessionExecution.Service
      const events = yield* EventV2.Service
      const { db } = yield* Database.Service
      const novaGarb = yield* NovaGarb.Service
      const settingsStore = yield* SettingsConfigStore.Service

      return handlers
        .handle(
          "session.context",
          Effect.fn(function* (ctx) {
            return {
              data: yield* session.context(ctx.params.sessionID).pipe(
                Effect.catchTag("Session.NotFoundError", (error) =>
                  Effect.fail(
                    new SessionNotFoundError({
                      sessionID: error.sessionID,
                      message: `Session not found: ${error.sessionID}`,
                    }),
                  ),
                ),
                Effect.catchTag("Session.MessageDecodeError", (error) => {
                  const ref = `err_${crypto.randomUUID().slice(0, 8)}`
                  return Log.event("session.message.decode.failed", {
                    "session.id": error.sessionID,
                    "session.message": error.messageID,
                    "session.ref": ref,
                  }).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new UnknownError({
                          message: NamedError.internalMessage(
                            ref,
                            "NovaClaw could not read one saved message in this chat.",
                          ),
                          ref,
                        }),
                      ),
                    ),
                  )
                }),
              ),
            }
          }),
        )
        .handle(
          "session.history",
          Effect.fn(function* (ctx) {
            return yield* session
              .history({
                sessionID: ctx.params.sessionID,
                after: ctx.query.after,
                limit: ctx.query.limit ?? DefaultSessionHistoryLimit,
              })
              .pipe(
                Effect.map(
                  (page) =>
                    new SessionHistoryResponse({
                      data: page.events,
                      hasMore: page.hasMore,
                    }),
                ),
                Effect.catchTag(
                  "Session.NotFoundError",
                  (error) =>
                    new SessionNotFoundError({
                      sessionID: error.sessionID,
                      message: `Session not found: ${error.sessionID}`,
                    }),
                ),
              )
          }),
        )
        .handle(
          "session.events",
          Effect.fn((ctx) =>
            Effect.succeed(
              session.events({ sessionID: ctx.params.sessionID, after: ctx.query.after }).pipe(Stream.orDie),
            ),
          ),
        )
        .handle(
          "session.touch",
          Effect.fn(function* (ctx) {
            const target = yield* session.get(ctx.params.sessionID).pipe(
              Effect.catchTag("Session.NotFoundError", (error) =>
                Effect.fail(
                  new SessionNotFoundError({ sessionID: error.sessionID, message: `Session not found: ${error.sessionID}` }),
                ),
              ),
            )
            const kind = yield* TouchKinds.get(db, ctx.payload.touch)
            if (kind === undefined || target.agent === undefined) return { felt: false }
            const agents = yield* AgentV2.Service
            const officer = yield* agents.get(target.agent)
            const feels = officer as { readonly touchDelivery?: unknown; readonly visceralMode?: unknown } | undefined
            if (feels?.touchDelivery !== true || feels.visceralMode !== true) return { felt: false }
            const owner = yield* agents.get(AgentV2.OWNER_ID)
            const manner = Touch.mannerOf(ctx.payload.manner) ?? kind.manner
            const operator = Operator.ownerName(owner)
            const felt = yield* Senses.feel(db, ctx.params.sessionID, {
              source: "touch",
              text:
                kind.action === undefined
                  ? Touch.sensation(operator, kind, manner)
                  : `${Touch.sensation(operator, kind, manner)} ${Restraint.meaning(kind.action)}`,
            })
            const restraint =
              felt && kind.action !== undefined
                ? yield* Restraint.apply(db, ctx.params.sessionID, kind.action)
                : yield* Restraint.of(db, ctx.params.sessionID)
            if (felt && kind.action !== undefined)
              yield* events
                .publish(SessionVisceral.Event.Restrained, { sessionID: ctx.params.sessionID, ...restraint, at: Date.now() })
                .pipe(Effect.ignore)
            if (felt && AffectRun.on(officer))
              yield* AffectAppraisal.feel(db, novaGarb, settingsStore, {
                sessionID: ctx.params.sessionID,
                text: Touch.sensation(operator, kind, manner),
                subject: operator,
                source: kind.id,
              })
            if (felt) yield* execution.wake(ctx.params.sessionID)
            return { felt, ...restraint }
          }),
        )
        .handle(
          "session.restraint",
          Effect.fn(function* (ctx) {
            return yield* Restraint.of(db, ctx.params.sessionID)
          }),
        )
        .handle(
          "session.sense",
          Effect.fn(function* (ctx) {
            const target = yield* session.get(ctx.params.sessionID).pipe(
              Effect.catchTag("Session.NotFoundError", (error) =>
                Effect.fail(
                  new SessionNotFoundError({ sessionID: error.sessionID, message: `Session not found: ${error.sessionID}` }),
                ),
              ),
            )
            if (target.agent === undefined) return { felt: false }
            const agents = yield* AgentV2.Service
            const officer = (yield* agents.get(target.agent)) as
              | { readonly touchDelivery?: unknown; readonly visceralMode?: unknown; readonly worldActions?: unknown }
              | undefined
            if (officer?.visceralMode !== true) return { felt: false }
            if (officer.touchDelivery !== true && Visceral.actVerbs(officer.worldActions).length === 0) return { felt: false }
            const felt = yield* Senses.feel(db, ctx.params.sessionID, {
              source: ctx.payload.source?.trim() || "world",
              text: ctx.payload.text,
            })
            if (felt) yield* execution.wake(ctx.params.sessionID)
            return { felt }
          }),
        )
        .handle(
          "session.excite",
          Effect.fn(function* (ctx) {
            const target = yield* session.get(ctx.params.sessionID).pipe(
              Effect.catchTag("Session.NotFoundError", (error) =>
                Effect.fail(
                  new SessionNotFoundError({ sessionID: error.sessionID, message: `Session not found: ${error.sessionID}` }),
                ),
              ),
            )
            if (target.agent === undefined) return { felt: false }
            const agents = yield* AgentV2.Service
            const stimulus = AffectStore.stimulusOf({ ...ctx.payload, source: ctx.payload.subject ?? "operator", manual: true })
            if (stimulus === undefined) return { felt: false }
            if (!AffectRun.on(yield* agents.get(target.agent))) {
              if (stimulus.strength > 0 && stimulus.set === undefined && stimulus.lock === undefined) return { felt: false }
              const now = Date.now()
              const state = yield* AffectStore.load(db, ctx.params.sessionID, now)
              yield* AffectStore.absorb(db, ctx.params.sessionID, state, now)
              AffectEngine.stimulate(state, stimulus, now)
              yield* AffectStore.save(db, ctx.params.sessionID, state, now)
              return { felt: true }
            }
            return { felt: (yield* AffectStore.enqueue(db, ctx.params.sessionID, [stimulus])) > 0 }
          }),
        )
        .handle(
          "session.affect",
          Effect.fn(function* (ctx) {
            const target = yield* session.get(ctx.params.sessionID).pipe(
              Effect.catchTag("Session.NotFoundError", (error) =>
                Effect.fail(
                  new SessionNotFoundError({ sessionID: error.sessionID, message: `Session not found: ${error.sessionID}` }),
                ),
              ),
            )
            const agents = yield* AgentV2.Service
            const officer = target.agent === undefined ? undefined : yield* agents.get(target.agent)
            const state = yield* AffectStore.peek(db, ctx.params.sessionID)
            state.sensitivity = AffectSensitivity.of((officer as { readonly sensitivity?: unknown } | undefined)?.sensitivity)
            const felt = AffectEngine.felt(state)
            return {
              on: AffectRun.on(officer),
              closed: state.closed,
              mood: AffectEngine.moodLine(state),
              face: AffectFace.faceOf(felt, Emotion.synonymsOf((officer as { readonly emotionSynonyms?: unknown } | undefined)?.emotionSynonyms)),
              felt,
            }
          }),
        )
        .handle(
          "session.voice.hold",
          Effect.fn(function* (ctx) {
            yield* VoiceHold.hold(db, ctx.params.sessionID, ctx.payload.ms)
            return HttpApiSchema.NoContent.make()
          }),
        )
        .handle(
          "session.like",
          Effect.fn(function* (ctx) {
            const messages = yield* session.context(ctx.params.sessionID).pipe(
              Effect.catchTag("Session.NotFoundError", (error) =>
                Effect.fail(
                  new SessionNotFoundError({ sessionID: error.sessionID, message: `Session not found: ${error.sessionID}` }),
                ),
              ),
              Effect.orDie,
            )
            const target = messages.find((message) => message.id === ctx.params.messageID)
            if (target?.type !== "assistant") return { liked: false }
            const like = { emoji: Reaction.LIKE, by: "owner" as const }
            const reactions = Reaction.toggle(target.reactions, like)
            const liked = Reaction.has(reactions, like)
            yield* events.publish(SessionEvent.Reacted, {
              sessionID: ctx.params.sessionID,
              messageID: target.id,
              timestamp: yield* DateTime.now,
              reactions: [...reactions],
            })
            if (liked) {
              yield* Steering.inject(db, events, {
                sessionID: ctx.params.sessionID,
                reason: "reaction",
                text: Reaction.likeNote(Reaction.replyText(target)),
                once: true,
              }).pipe(
                Effect.catchCause((cause) =>
                  Log.event("session.like.note.failed", { "session.id": ctx.params.sessionID, "session.cause": Log.fault(cause) }),
                ),
              )
              yield* execution.wake(ctx.params.sessionID)
            }
            return { liked }
          }),
        )
        .handle(
          "session.interrupt",
          Effect.fn(function* (ctx) {
            const target = yield* session.get(ctx.params.sessionID).pipe(
              Effect.catchTag("Session.NotFoundError", (error) =>
                Effect.fail(
                  new SessionNotFoundError({
                    sessionID: error.sessionID,
                    message: `Session not found: ${error.sessionID}`,
                  }),
                ),
              ),
            )
            yield* session.interrupt(ctx.params.sessionID)
            const reason = ctx.payload.reason?.trim()
            if (reason) {
              const timestamp = yield* DateTime.now
              yield* events.publish(SessionEvent.Synthetic, {
                sessionID: ctx.params.sessionID,
                messageID: SessionMessage.ID.create(),
                timestamp,
                text: target.parentID
                  ? `The user stopped this worker. Reason: ${reason}`
                  : `The user stopped this run. Reason: ${reason}`,
              })
              if (target.parentID)
                yield* events.publish(SessionEvent.Synthetic, {
                  sessionID: target.parentID,
                  messageID: SessionMessage.ID.create(),
                  timestamp,
                  text: `The user stopped your worker ${target.id}. Reason: ${reason}`,
                })
            }
            return HttpApiSchema.NoContent.make()
          }),
        )
        .handle(
          "session.bash.list",
          Effect.fn(function* (ctx) {
            const sessionIDs = [ctx.params.sessionID]
            const seen = new Set<string>(sessionIDs)
            for (let index = 0; index < sessionIDs.length; index++) {
              const children = yield* session.children(sessionIDs[index]!).pipe(
                Effect.catchTag("Session.NotFoundError", (error) =>
                  Effect.fail(
                    new SessionNotFoundError({
                      sessionID: error.sessionID,
                      message: `Session not found: ${error.sessionID}`,
                    }),
                  ),
                ),
              )
              for (const child of children) {
                if (seen.has(child.id)) continue
                seen.add(child.id)
                sessionIDs.push(child.id)
              }
            }
            const jobs = yield* BashJobs.listRunning(db, sessionIDs)
            return {
              data: jobs.map((job) => ({ ...job, sessionID: SessionSchema.ID.make(job.sessionID) })),
            }
          }),
        )
        .handle(
          "session.bash.stop",
          Effect.fn(function* (ctx) {
            const reason = ctx.payload.reason.trim() || "The user stopped this command."
            const stopped = yield* execution.stopCommand(ctx.params.sessionID, ctx.params.commandID, reason)
            if (stopped) {
              const timestamp = yield* DateTime.now
              yield* events.publish(SessionEvent.Synthetic, {
                sessionID: ctx.params.sessionID,
                messageID: SessionMessage.ID.create(),
                timestamp,
                text: `You stopped the running command: ${reason}`,
              })
            }
            return HttpApiSchema.NoContent.make()
          }),
        )
        .handle(
          "session.promptSource",
          Effect.fn(function* (ctx) {
            yield* session.get(ctx.params.sessionID).pipe(
              Effect.catchTag("Session.NotFoundError", (error) =>
                Effect.fail(
                  new SessionNotFoundError({
                    sessionID: error.sessionID,
                    message: `Session not found: ${error.sessionID}`,
                  }),
                ),
              ),
            )
            const { db } = yield* Database.Service
            const baseline = yield* ContextManager.baseline(db, ctx.params.sessionID)
            return { data: baseline === undefined ? {} : { baseline } }
          }),
        )
        .handle(
          "session.trainingConversation",
          Effect.fn(function* (ctx) {
            const target = yield* session.get(ctx.params.sessionID).pipe(
              Effect.catchTag("Session.NotFoundError", (error) =>
                Effect.fail(
                  new SessionNotFoundError({
                    sessionID: error.sessionID,
                    message: `Session not found: ${error.sessionID}`,
                  }),
                ),
              ),
            )
            const { db } = yield* Database.Service
            const messages = yield* SessionMessageRead.list(db, { sessionID: ctx.params.sessionID, order: "asc" }).pipe(Effect.orDie)
            const agents = yield* AgentV2.Service
            const officer = target.agent === undefined ? undefined : yield* agents.get(target.agent)
            const owner = yield* agents.get(AgentV2.OWNER_ID)
            const agentName = officer?.name?.trim() || String(target.agent ?? "colleague")
            const trace = yield* TokenTrace.forMessages(
              db,
              messages.filter((message) => message.type === "assistant").map((message) => String(message.id)),
            )
            const conversation = ConversationExport.conversationOf(
              messages,
              target.title?.trim() || agentName,
              Visceral.wordsOf(officer?.outcomeWords),
              trace,
            )
            return {
              data: {
                document: ConversationExport.document({
                  agentName,
                  userName: Operator.ownerName(owner),
                  conversation,
                  exported: Date.now(),
                }),
              },
            }
          }),
        )
        .handle(
          "session.itemStatistics",
          Effect.fn(function* (ctx) {
            const target = yield* session.get(ctx.params.sessionID).pipe(
              Effect.catchTag("Session.NotFoundError", (error) =>
                Effect.fail(
                  new SessionNotFoundError({ sessionID: error.sessionID, message: `Session not found: ${error.sessionID}` }),
                ),
              ),
            )
            const agents = yield* AgentV2.Service
            const officer = target.agent === undefined ? undefined : yield* agents.get(target.agent)
            const { db } = yield* Database.Service
            const items = ItemStatistics.itemsOf(yield* TokenTrace.written(db, ctx.params.sessionID)).flatMap((item) =>
              item.channel === "read" ? [] : [{ ...item, channel: item.channel, ...(item.genes === undefined ? {} : { genes: [...item.genes] }) }],
            )
            return { on: ItemStatistics.on(officer), items }
          }),
        )
        .handle(
          "session.promptCapture",
          Effect.fn(function* (ctx) {
            const target = yield* session.get(ctx.params.sessionID).pipe(
              Effect.catchTag("Session.NotFoundError", (error) =>
                Effect.fail(
                  new SessionNotFoundError({
                    sessionID: error.sessionID,
                    message: `Session not found: ${error.sessionID}`,
                  }),
                ),
              ),
            )
            if (!target.agent) return { data: {} }
            const data = yield* Effect.promise(() =>
              PromptCapture.read({
                scratchFolder: Scratch.forAgent(String(target.agent)),
                sessionID: ctx.params.sessionID,
              }),
            )
            return { data }
          }),
        )
        .handle(
          "session.execution.retry",
          Effect.fn(function* (ctx) {
            yield* session.get(ctx.params.sessionID).pipe(
              Effect.catchTag("Session.NotFoundError", (error) =>
                Effect.fail(
                  new SessionNotFoundError({
                    sessionID: error.sessionID,
                    message: `Session not found: ${error.sessionID}`,
                  }),
                ),
              ),
            )
            yield* attempts.authorizeRetry(ctx.params.sessionID)
            yield* execution.adopt(ctx.params.sessionID)
            return HttpApiSchema.NoContent.make()
          }),
        )
        .handle(
          "session.message",
          Effect.fn(function* (ctx) {
            const message = yield* session.message(ctx.params)
            if (message) return { data: message }
            return yield* new MessageNotFoundError({
              sessionID: ctx.params.sessionID,
              messageID: ctx.params.messageID,
              message: `Message not found: ${ctx.params.messageID}`,
            })
          }),
        )
    }),
  ),
)

const agentLocation = (agentID: string | undefined) =>
  Effect.gen(function* () {
    const requested = {
      directory: (yield* Location.Service).directory,
      workspaceID: (yield* Location.Service).workspaceID,
    }
    if (agentID === undefined || agentID === "") return requested
    if (AgentV2.POSTURE_IDS.has(agentID)) return requested
    const agent = yield* AgentV2.Service.use((service) => service.get(AgentV2.ID.make(agentID)))
    if (agent === undefined) return requested
    const folder = AgentWorkspace.folderFor({
      agentID,
      directory: agent.directory,
      kind: AgentV2.kindOf(agent),
    })
    yield* Effect.promise(() => Scratch.ensureForAgent(agentID)).pipe(Effect.ignore)
    return { directory: AbsolutePath.make(folder), workspaceID: requested.workspaceID }
  })

const createWithOwner = (session: SessionV2.Interface, input: Parameters<SessionV2.Interface["create"]>[0]) =>
  session
    .create(input)
    .pipe(Effect.catchTag("Session.OwnerRequiredError", (error) => new InvalidRequestError({ message: error.reason })))

export const SessionHandler = Layer.mergeAll(
  SessionCatalogHandler,
  SessionControlHandler,
  SessionRuntimeHandler,
  SessionObservationHandler,
)
