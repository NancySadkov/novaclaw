import { SessionMessage } from "@novaclaw/schema/session-message"
import { SessionInput } from "@novaclaw/schema/session-input"
import { SessionReceipt as SessionReceiptSchema } from "@novaclaw/schema/session-receipt"
import { PromptInput } from "@novaclaw/schema/prompt-input"
import { Prompt } from "@novaclaw/schema/prompt"
import { Session } from "@novaclaw/schema/session"
import { AbsolutePath, NonNegativeInt, PositiveInt, RelativePath, statics } from "@novaclaw/schema/schema"
import { Workspace } from "@novaclaw/schema/workspace"
import { Context, Effect, Encoding, Result, Schema, SchemaGetter, Struct } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware, HttpApiSchema, OpenApi } from "effect/unstable/httpapi"
import {
  ConflictError,
  InvalidCursorError,
  InvalidRequestError,
  MessageNotFoundError,
  ServiceUnavailableError,
  SessionNotFoundError,
  UnknownError,
} from "../errors"
import { Agent } from "@novaclaw/schema/agent"
import { Model } from "@novaclaw/schema/model"
import { Location } from "@novaclaw/schema/location"
import { Revert } from "@novaclaw/schema/revert"
import { SessionEvent } from "@novaclaw/schema/session-event"
import { SessionFeature } from "@novaclaw/schema/session-feature"
import { SessionStrict } from "@novaclaw/schema/session-strict"
import { SessionTodo } from "@novaclaw/schema/session-todo"
import { SessionPresence } from "@novaclaw/schema/session-presence"
import { SessionExecution } from "@novaclaw/schema/session-execution"

const SessionsQueryFields = {
  workspace: Workspace.ID.pipe(Schema.optional),
  roots: Schema.Literals(["true", "false"])
    .pipe(
      Schema.decodeTo(Schema.Boolean, {
        decode: SchemaGetter.transform((value) => value === "true"),
        encode: SchemaGetter.transform((value) => (value ? "true" : "false")),
      }),
      Schema.optional,
    )
    .annotate({ description: "When true, only root sessions (no parent) are returned — the threads-tree top level." }),
  limit: Schema.NumberFromString.pipe(Schema.decodeTo(PositiveInt), Schema.optional).annotate({
    description: "Maximum number of sessions to return. Defaults to the newest 50 sessions.",
  }),
  order: Schema.optional(Schema.Union([Schema.Literal("asc"), Schema.Literal("desc")])).annotate({
    description: "Session order for the first page. Use desc for newest first or asc for oldest first.",
  }),
  search: Schema.optional(Schema.String),
}

const featureSwitch = Schema.Boolean.pipe(Schema.optional)
const createFeatureSwitches = Object.fromEntries(
  SessionFeature.Name.literals.map((name) => [name, featureSwitch]),
) as { readonly [Name in SessionFeature.Name]: typeof featureSwitch }

const SessionsDirectoryQuery = Schema.Struct({
  ...SessionsQueryFields,
  directory: AbsolutePath,
})

const SessionsUnderQuery = Schema.Struct({
  ...SessionsQueryFields,
  under: AbsolutePath,
})

const SessionsAllQuery = Schema.Struct(SessionsQueryFields)

const withCursor = <Fields extends Schema.Struct.Fields>(schema: Schema.Struct<Fields>) =>
  schema.mapFields((fields) => ({
    ...Struct.omit(fields, ["limit"]),
    anchor: Session.ListAnchor,
  }))

const SessionsCursorInput = Schema.Union([
  withCursor(SessionsDirectoryQuery),
  withCursor(SessionsUnderQuery),
  withCursor(SessionsAllQuery),
])
const SessionsCursorJson = Schema.fromJsonString(SessionsCursorInput)
const encodeSessionsCursor = Schema.encodeSync(SessionsCursorJson)
const decodeSessionsCursor = Schema.decodeUnknownEffect(SessionsCursorJson)
const invalidCursor = "Invalid cursor" as const

export const SessionsCursor = Schema.String.pipe(
  Schema.brand("SessionsCursor"),
  statics((schema) => {
    const make = schema.make.bind(schema)
    return {
      make: (input: typeof SessionsCursorInput.Type) => make(Encoding.encodeBase64Url(encodeSessionsCursor(input))),
      parse: (input: string) =>
        Effect.suspend(() => {
          const result = Encoding.decodeBase64UrlString(input)
          return Result.isFailure(result)
            ? Effect.fail(invalidCursor)
            : decodeSessionsCursor(result.success).pipe(Effect.mapError(() => invalidCursor))
        }),
    }
  }),
)
export type SessionsCursor = typeof SessionsCursor.Type

const SessionActive = Schema.Struct({
  type: Schema.Literal("running"),
}).annotate({ identifier: "SessionActive" })


const SessionConfigFieldResolution = Schema.Struct({
  value: Schema.optional(Schema.Unknown),
  origin: Session.ID.pipe(Schema.optional),
  declaredBy: Schema.Array(Session.ID),
  source: Schema.optional(
    Schema.Union([
      Schema.Struct({ kind: Schema.Literal("instance") }),
      Schema.Struct({ kind: Schema.Literal("project"), file: Schema.String }),
      Schema.Struct({ kind: Schema.Literal("agent"), agentID: Schema.String }),
    ]),
  ),
}).annotate({ identifier: "SessionConfigFieldResolution" })

export const SessionConfigResolved = Schema.Struct({
  sessionID: Session.ID,
  chain: Schema.Array(Session.ID),
  defaults: Schema.Record(Schema.String, Schema.Unknown),

  resolved: Schema.Record(Schema.String, Schema.Unknown),
  fields: Schema.Record(Schema.String, SessionConfigFieldResolution),
}).annotate({ identifier: "SessionConfigResolved" })

const SessionHistoryLimit = PositiveInt.check(Schema.isLessThanOrEqualTo(100))

export const SessionHistoryQuery = Schema.Struct({
  limit: Schema.NumberFromString.pipe(Schema.decodeTo(SessionHistoryLimit), Schema.optional),
  after: Schema.NumberFromString.pipe(Schema.decodeTo(NonNegativeInt), Schema.optional),
})

export class SessionHistoryResponse extends Schema.Class<SessionHistoryResponse>("SessionHistory")({
  data: Schema.Array(SessionEvent.DurableWire),
  hasMore: Schema.Boolean,
}) {}

export const SessionBashJob = Schema.Struct({
  id: Schema.String,
  sessionID: Session.ID,
  command: Schema.String,
  startedAt: NonNegativeInt,
}).annotate({ identifier: "SessionBashJob" })

const SessionsQueryCursor = SessionsCursor.annotate({
  description: "Opaque pagination cursor returned as cursor.previous or cursor.next in the previous response.",
})

export const SessionsQuery = Schema.Struct({
  ...SessionsQueryFields,
  directory: AbsolutePath.pipe(Schema.optional),
  under: AbsolutePath.pipe(Schema.optional),
  cursor: SessionsQueryCursor.pipe(Schema.optional),
}).annotate({ identifier: "SessionsQuery" })

export const makeSessionGroups = <
  LocationId extends HttpApiMiddleware.AnyId,
  LocationService,
  I extends HttpApiMiddleware.AnyId,
  S,
  WorkspaceRoutingId extends HttpApiMiddleware.AnyId,
  WorkspaceRoutingService,
>(
  locationMiddleware: Context.Key<LocationId, LocationService>,
  sessionLocationMiddleware: Context.Key<I, S>,
  workspaceRoutingMiddleware: Context.Key<WorkspaceRoutingId, WorkspaceRoutingService>,
) =>
  [
    HttpApiGroup.make("server.session.catalog")
      .add(
        HttpApiEndpoint.get("session.list", "/api/session", {
          query: SessionsQuery,
          success: Schema.Struct({
            data: Schema.Array(Session.Info),
            cursor: Schema.Struct({
              previous: SessionsCursor.pipe(Schema.optional),
              next: SessionsCursor.pipe(Schema.optional),
            }),
          }).annotate({ identifier: "SessionsResponse" }),
          error: [InvalidCursorError, InvalidRequestError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "v2.session.list",
            summary: "List sessions",
            description:
              "Retrieve sessions in the requested order. Items keep that order across pages; use cursor.next or cursor.previous to move through the ordered list.",
          }),
        ),
      )
      .add(
        HttpApiEndpoint.post("session.create", "/api/session", {
          payload: Schema.Struct({
            id: Session.ID.pipe(Schema.optional),
            parentID: Session.ID.pipe(Schema.optional),
            agent: Agent.ID.pipe(Schema.optional),
            model: Model.Ref.pipe(Schema.optional),
            device: Schema.NonEmptyString.pipe(Schema.optional),
            controlBinding: Schema.NonEmptyString.pipe(Schema.optional),
            type: Schema.Literals(["interactive", "sub-agent", "goal-oriented"]).pipe(
              Schema.optional,
            ),
            priority: Schema.Finite.pipe(Schema.optional),
            responder: Schema.Literals(["nova", "operator"]).pipe(Schema.optional),
            location: Location.Ref.pipe(Schema.optional),
            title: Schema.String.pipe(Schema.optional),
            strict: SessionStrict.Override.pipe(Schema.optional),
            ...createFeatureSwitches,
          }),
          success: Schema.Struct({ data: Session.Info }),
          error: InvalidRequestError,
        })
          // 🔴 Without this the handler cannot resolve `Location.Service` and has nothing to fall back
          // on but `process.cwd()`. The description right below has always said "at the requested
          // location" — this is what makes that true when the payload omits one.
          .middleware(locationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.create",
              summary: "Create session",
              description: "Create a session at the requested location.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.post("session.import", "/api/session/import", {
          payload: Schema.Struct({
            data: Schema.Unknown,
            agent: Agent.ID.pipe(Schema.optional),
            directory: AbsolutePath.pipe(Schema.optional),
            title: Schema.String.pipe(Schema.optional),
          }),
          success: Schema.Struct({
            data: Schema.Struct({
              sessionID: Session.ID,
              imported: Schema.Finite,
              skipped: Schema.Finite,
            }),
          }),
          error: InvalidRequestError,
        })
          .middleware(locationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.import",
              summary: "Import session",
              description:
                "Create a session from an exported transcript (agent-harness compatible). No model is called; the messages are recorded as history.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.put("session.tags.set", "/api/session/:sessionID/tags", {
          params: { sessionID: Session.ID },
          payload: Schema.Struct({ tags: Schema.Array(Schema.String) }),
          success: HttpApiSchema.NoContent,
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.tags.set",
              summary: "Set session tags",
              description:
                "Replace the chat's tag set — tags organize chat processes; tag a root to organize its thread tree.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.get("session.tags.all", "/api/tag", {
          success: Schema.Struct({ data: Schema.Record(Schema.String, Schema.Array(Schema.String)) }),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "v2.session.tags.all",
            summary: "List all session tags",
            description: "The instance-wide tag map: session id → tags. The client store's bootstrap source.",
          }),
        ),
      )
      .add(
        HttpApiEndpoint.post("session.presence.report", "/api/session/:sessionID/presence", {
          params: { sessionID: Session.ID },
          payload: Schema.Struct({
            viewerID: Schema.NonEmptyString,
            kind: SessionPresence.ViewerKind,
            label: Schema.NonEmptyString,
            writing: Schema.Boolean.pipe(Schema.optional),
            action: Schema.Literals(["report", "claim", "detach"]),
          }),
          success: Schema.Struct({ data: SessionPresence.Snapshot }),
          error: SessionNotFoundError,
        })
          // Not for the location services — for the 404. This middleware already proves the session
          // exists before the handler runs, which is what keeps an in-memory presence map from
          // growing a room for a session id that was never real.
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.presence.report",
              summary: "Report presence on a session",
              description:
                "Attach a viewer, say 'still here', take over control, or detach. Returns the session's whole presence snapshot; every attached surface also receives it as `session.presence.updated`.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.get("session.presence.all", "/api/presence", {
          success: Schema.Struct({ data: Schema.Record(Session.ID, SessionPresence.Snapshot) }),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "v2.session.presence.all",
            summary: "List session presence",
            description:
              "Sessions with someone attached right now: session id → presence. The client store's bootstrap source; sessions absent from the result are unattended. This instance answers only for its OWN sessions — it is not a directory of who is online.",
          }),
        ),
      )
      .add(
        HttpApiEndpoint.get("session.active", "/api/session/active", {
          success: Schema.Struct({ data: Schema.Record(Session.ID, SessionActive) }),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "v2.session.active",
            summary: "List active sessions",
            description:
              "Retrieve foreground Session drains currently owned by this NovaClaw process. Sessions absent from the result are inactive.",
          }),
        ),
      )
      .add(
        HttpApiEndpoint.get("session.execution.list", "/api/session/execution", {
          query: {
            sessionID: Schema.optional(Session.ID),
          },
          success: Schema.Struct({ data: Schema.Array(SessionExecution.Info) }),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "v2.session.execution.list",
            summary: "Inspect durable session execution",
            description:
              "List durable execution and recovery state, including paused failures and their human-readable details. Pass sessionID to inspect one session without transferring the whole ledger.",
          }),
        ),
      )
      .add(
        HttpApiEndpoint.get("session.receipt", "/api/session/:sessionID/receipt", {
          params: { sessionID: Session.ID },
          success: Schema.Struct({ data: SessionReceiptSchema.Info }),
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.receipt",
              summary: "Task receipt",
              description:
                "What this session's current attempt declared and what it checked: the frozen plan, " +
                "each quality check that ran with its command and exit code, and any spawned children.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.get("session.get", "/api/session/:sessionID", {
          params: { sessionID: Session.ID },
          success: Schema.Struct({ data: Session.Info }),
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.get",
              summary: "Get session",
              description: "Retrieve a session by ID.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.get("session.diff", "/api/session/:sessionID/diff", {
          params: { sessionID: Session.ID },
          success: Schema.Struct({ data: Schema.Array(Session.ChangeDiff) }),
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(OpenApi.annotations({
            identifier: "v2.session.diff",
            summary: "Get session changes",
            description: "Read saved file patches when opening a session's changes review.",
          })),
      )
      // V1-nuke A0 (todo.md ☢️): the native twins of the last live bare-/session reads/ops —
      // children (threads tree), update (rename/metadata), remove, fork, todo. Same core ops the V1
      // handlers already routed to (F1c/F1f); only the wire shape changes (native Session.Info).
      .add(
        HttpApiEndpoint.get("session.children", "/api/session/:sessionID/children", {
          params: { sessionID: Session.ID },
          success: Schema.Struct({ data: Schema.Array(Session.Info) }),
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.children",
              summary: "List child sessions",
              description: "Retrieve the sessions forked or spawned from the given parent session.",
            }),
          ),
      )
      // Placed beside `children` rather than beside `update`: both are reads ABOUT the session tree,
      // and this one is the only way to observe the tree's effect on a session from outside the process.
      .add(
        HttpApiEndpoint.get("session.config", "/api/session/:sessionID/config", {
          params: { sessionID: Session.ID },
          success: Schema.Struct({ data: SessionConfigResolved }),
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.config",
              summary: "Resolve session config",
              description:
                "Resolve a session's effective configuration by walking its parent chain root-ward (undefined = inherit), and report which ancestor supplied each field.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.patch("session.update", "/api/session/:sessionID", {
          params: { sessionID: Session.ID },
          payload: Schema.Struct({
            title: Schema.optional(Schema.String),
            metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
            device: Schema.optional(Schema.NullOr(Schema.NonEmptyString)),
            archived: Schema.optional(Schema.NullOr(Schema.Finite)),
          }),
          success: Schema.Struct({ data: Session.Info }),
          error: [SessionNotFoundError, InvalidRequestError],
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.update",
              summary: "Update session",
              description:
                "Rename a session, replace its metadata, archive it, or set/remove its Device pin; returns the updated record.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.delete("session.remove", "/api/session/:sessionID", {
          params: { sessionID: Session.ID },
          success: HttpApiSchema.NoContent,
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.remove",
              summary: "Delete session",
              description: "Permanently delete a session and its descendants (messages, todos, tags cascade).",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.post("session.fork", "/api/session/:sessionID/fork", {
          params: { sessionID: Session.ID },
          query: {
            messageID: Schema.optional(SessionMessage.ID),
          },
          success: Schema.Struct({ data: Session.Info }),
          error: [SessionNotFoundError, MessageNotFoundError],
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.fork",
              summary: "Fork session",
              description:
                "Clone a session's transcript into a fresh session, optionally truncated at (and excluding) a message.",
            }),
          ),
      )
      // 🔴 **One tag per group, and each name distinct.** All four session groups used to declare
      // the single name `sessions`, which put 41 operations in one undifferentiated heading AND
      // pushed four identically-named entries into the document's `tags` array — names OpenAPI 3.1
      // requires to be unique, and which renderers turn into four duplicate navigation sections.
      // The split into four groups already exists for middleware reasons and it happens to be the
      // honest taxonomy: the roster, what a session runs WITH, driving its turn, and watching it.
      .annotateMerge(
        OpenApi.annotations({
          title: "sessions",
          description:
            "The session roster: create, list, read, retitle, tag, fork and remove a session, and see who is attached to one.",
        }),
      )
      .middleware(workspaceRoutingMiddleware),
    HttpApiGroup.make("server.session.control")
      .add(
        HttpApiEndpoint.get("session.pending", "/api/session/:sessionID/pending", {
          params: { sessionID: Session.ID },
          success: Schema.Struct({
            data: Schema.Array(
              Schema.Struct({
                id: SessionMessage.ID,
                text: Schema.String,
                delivery: SessionInput.Delivery,
                editable: Schema.Boolean,
                timeCreated: Schema.Finite,
                origin: Prompt.fields.origin,
              }),
            ),
          }).annotate({ identifier: "SessionPendingResponse" }),
          error: [SessionNotFoundError, UnknownError],
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.pending",
              summary: "Queued prompts not yet read by the agent",
              description:
                "Inputs admitted for this session that the runner has not promoted into the transcript yet, oldest first. A prompt sent mid-turn waits here until the current step finishes; it is never dropped.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.delete("session.cancelPending", "/api/session/:sessionID/pending/:messageID", {
          params: { sessionID: Session.ID, messageID: SessionMessage.ID },
          success: Schema.Struct({ data: Schema.Boolean }).annotate({
            identifier: "SessionPendingCancelResponse",
          }),
          error: [SessionNotFoundError, UnknownError],
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.cancelPending",
              summary: "Cancel a queued prompt",
              description:
                "Withdraw an admitted prompt only while it has not entered model context. Returns false when it was already promoted or absent.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.get("session.todo", "/api/session/:sessionID/todo", {
          params: { sessionID: Session.ID },
          success: Schema.Struct({ data: Schema.Array(SessionTodo.Info) }),
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.todo",
              summary: "Get session todos",
              description: "Retrieve the todo list the session's agent maintains.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.post("session.switchAgent", "/api/session/:sessionID/agent", {
          params: { sessionID: Session.ID },
          payload: Schema.Struct({ agent: Agent.ID }),
          success: HttpApiSchema.NoContent,
          error: [SessionNotFoundError, ConflictError],
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.switchAgent",
              summary: "Switch session agent",
              description:
                "Switch the agent used by subsequent provider turns. Refuses with 409 when that " +
                "colleague already has a chat — a colleague has exactly one.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.post("session.switchModel", "/api/session/:sessionID/model", {
          params: { sessionID: Session.ID },
          payload: Schema.Struct({ model: Schema.NullOr(Model.Ref) }),
          success: HttpApiSchema.NoContent,
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.switchModel",
              summary: "Switch session model",
              description: "Switch the model used by subsequent provider turns.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.post("session.switchResponder", "/api/session/:sessionID/responder", {
          params: { sessionID: Session.ID },
          payload: Schema.Struct({ responder: Schema.Literals(["nova", "operator"]) }),
          success: HttpApiSchema.NoContent,
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.switchResponder",
              summary: "Switch session responder (B10 handoff)",
              description:
                "Take control (operator) so Nova stops auto-responding, or hand back (nova) so it resumes and drains queued input.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.get("session.folder", "/api/session/:sessionID/folder", {
          params: { sessionID: Session.ID },
          success: Schema.Struct({
            data: Schema.Struct({
              directory: AbsolutePath,
              missing: Schema.optional(AbsolutePath),
            }),
          }),
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.folder",
              summary: "Where a session is working, and what it lost",
              description:
                "The session's current working folder, plus the folder it was created in when that one has gone " +
                "missing and the session was degraded into a scratch folder. `missing` is what lets a client offer to " +
                "repoint: without it the substitution is only visible as a one-off notice in the transcript, which a " +
                "reader who returns later has already scrolled past.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.post("session.repointFolder", "/api/session/:sessionID/folder", {
          params: { sessionID: Session.ID },
          payload: Schema.Struct({ directory: AbsolutePath }),
          success: HttpApiSchema.NoContent,
          error: Schema.Union([SessionNotFoundError, InvalidRequestError]),
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.repointFolder",
              summary: "Point a session at a different working folder",
              description:
                "Move this session's working folder. Written through the `working_folder` session component, so it " +
                "re-derives project identity, publishes the same Moved event an agent's own move would, and clears any " +
                "recorded missing-folder recovery. Exists because a folder that moved is something the USER knows and " +
                "the agent does not: when a working folder disappears the session degrades into a scratch folder and " +
                "keeps running, and only a person can say where the real one went.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.post("session.switchStrict", "/api/session/:sessionID/strict", {
          params: { sessionID: Session.ID },
          payload: Schema.Struct({ strict: Schema.NullOr(SessionStrict.Override) }),
          success: HttpApiSchema.NoContent,
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.switchStrict",
              summary: "Set the session's Strict-harness override (jh.md)",
              description:
                "Enable/disable Strict mode for this session and set its racing attempts + time budget; null clears the override back to inherit (parent chain, then global config). Applies from the next turn.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.post("session.switchFeature", "/api/session/:sessionID/feature", {
          params: { sessionID: Session.ID },
          payload: Schema.Struct({ feature: SessionFeature.Name, enabled: Schema.NullOr(Schema.Boolean) }),
          success: HttpApiSchema.NoContent,
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.switchFeature",
              summary:
                "Set a per-session harness-feature override (introspection · quality · affective · thinkingBudget)",
              description:
                "Enable/disable one harness feature for this session; null clears the override back to inherit (parent chain, then global config). Applies from the next turn.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.post("session.switchType", "/api/session/:sessionID/type", {
          params: { sessionID: Session.ID },
          payload: Schema.Struct({ type: Schema.Literals(["interactive", "goal-oriented"]) }),
          success: HttpApiSchema.NoContent,
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.switchType",
              summary: "Set the session's kernel thread type (Mode)",
              description:
                "Switch this chat between interactive and goal-oriented. Attendance derives from the chain root's type. Applies immediately.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.post("session.shell", "/api/session/:sessionID/shell", {
          params: { sessionID: Session.ID },
          payload: Schema.Struct({
            command: Schema.String,
          }),
          success: HttpApiSchema.NoContent,
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.shell",
              summary: "Run a shell command",
              description:
                "Run one shell command to completion against the session's location; the transcript renders from the durable shell events (no model turn).",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.post("session.command", "/api/session/:sessionID/command", {
          params: { sessionID: Session.ID },
          payload: Schema.Struct({
            command: Schema.String,
            arguments: Schema.String,
            agent: Schema.optional(Schema.String),
            model: Schema.optional(Schema.String).annotate({ description: "providerID/modelID" }),
            variant: Schema.optional(Schema.String),
            messageID: Schema.optional(Schema.String),
          }),
          success: HttpApiSchema.NoContent,
          error: [SessionNotFoundError, InvalidRequestError],
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.command",
              summary: "Run a slash command",
              description:
                "Expand and dispatch a slash command: a prompt-kind command runs a turn on this session; a subtask command spawns a child session (surfaced via session events).",
            }),
          ),
      )
      .annotateMerge(
        OpenApi.annotations({
          title: "session control",
          description:
            "What a session runs WITH: switch its agent, model, responder, folder, strictness, features and prompt override, and dispatch a shell or slash command.",
        }),
      )
      .middleware(workspaceRoutingMiddleware),
    HttpApiGroup.make("server.session.runtime")
      .add(
        HttpApiEndpoint.post("session.prompt", "/api/session/:sessionID/prompt", {
          params: { sessionID: Session.ID },
          payload: Schema.Struct({
            id: SessionMessage.ID.pipe(Schema.optional),
            prompt: PromptInput.Prompt,
            delivery: SessionInput.Delivery.pipe(Schema.optional),
            resume: Schema.Boolean.pipe(Schema.optional),
          }),
          success: Schema.Struct({ data: SessionInput.Admitted }),
          error: [ConflictError, SessionNotFoundError],
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.prompt",
              summary: "Send message",
              description: "Durably admit one session input and schedule agent-loop execution unless resume is false.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.post("session.compact", "/api/session/:sessionID/compact", {
          params: { sessionID: Session.ID },
          success: HttpApiSchema.NoContent,
          error: [SessionNotFoundError, ServiceUnavailableError],
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.compact",
              summary: "Compact session",
              description: "Compact a session conversation.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.post("session.wait", "/api/session/:sessionID/wait", {
          params: { sessionID: Session.ID },
          success: HttpApiSchema.NoContent,
          error: [SessionNotFoundError, ServiceUnavailableError],
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.wait",
              summary: "Wait for session",
              description:
                "Block until the session completes via exit() (its result is recorded). Times out after ~10 minutes with 503 — re-call to continue waiting.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.post("session.revert.stage", "/api/session/:sessionID/revert/stage", {
          params: { sessionID: Session.ID },
          payload: Schema.Struct({ messageID: SessionMessage.ID, files: Schema.Boolean.pipe(Schema.optional) }),
          success: Schema.Struct({ data: Revert.State }),
          error: [MessageNotFoundError, SessionNotFoundError, UnknownError],
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.revert.stage",
              summary: "Stage session revert",
              description: "Stage or move a reversible session boundary and optionally apply its file changes.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.post("session.revert.clear", "/api/session/:sessionID/revert/clear", {
          params: { sessionID: Session.ID },
          success: HttpApiSchema.NoContent,
          error: [SessionNotFoundError, UnknownError],
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({ identifier: "v2.session.revert.clear", summary: "Clear staged revert" }),
          ),
      )
      .add(
        HttpApiEndpoint.post("session.revert.commit", "/api/session/:sessionID/revert/commit", {
          params: { sessionID: Session.ID },
          success: HttpApiSchema.NoContent,
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({ identifier: "v2.session.revert.commit", summary: "Commit staged revert" }),
          ),
      )
      .annotateMerge(
        OpenApi.annotations({
          title: "session runtime",
          description:
            "Drive a session's turn: prompt it, wait for it to settle, compact it, and stage or commit a revert.",
        }),
      )
      .middleware(workspaceRoutingMiddleware),
    HttpApiGroup.make("server.session.observation")
      .add(
        HttpApiEndpoint.get("session.context", "/api/session/:sessionID/context", {
          params: { sessionID: Session.ID },
          success: Schema.Struct({ data: Schema.Array(SessionMessage.Message) }),
          error: [SessionNotFoundError, UnknownError],
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.context",
              summary: "Get session context",
              description:
                "Retrieve the active context messages for a session (all messages after the last compaction).",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.get("session.history", "/api/session/:sessionID/history", {
          params: { sessionID: Session.ID },
          query: SessionHistoryQuery,
          success: SessionHistoryResponse,
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.history",
              summary: "Get session history",
              description:
                "Read one finite page of public durable Session events after an exclusive aggregate sequence. Newly committed events may appear on later pages.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.get("session.events", "/api/session/:sessionID/event", {
          params: { sessionID: Session.ID },
          query: {
            after: Schema.NumberFromString.pipe(Schema.decodeTo(NonNegativeInt), Schema.optional),
          },
          success: HttpApiSchema.StreamSse({ data: SessionEvent.DurableWire }),
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.events",
              summary: "Subscribe to session events",
              description: "Replay durable events after an aggregate sequence, then continue with new durable events.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.post("session.sense", "/api/session/:sessionID/sense", {
          params: { sessionID: Session.ID },
          payload: Schema.Struct({ text: Schema.String, source: Schema.String.pipe(Schema.optional) }),
          success: Schema.Struct({ felt: Schema.Boolean }),
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.sense",
              summary: "Report what happens around a colleague",
              description:
                "A world adapter (a game, a robot, a sensor) tells the colleague of this session what just happened around it, in one plain sentence such as \"A suspect points a pistol at you.\". The colleague senses it at once, mid-thought or as a feel result, the same way it feels a touch, and an idle colleague wakes to it. It answers with ~act~ using the verbs set in its World actions. Answers felt false when the colleague has Visceral mode off, or neither touch nor world actions on, or the text is empty.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.post("session.touch", "/api/session/:sessionID/touch", {
          params: { sessionID: Session.ID },
          payload: Schema.Struct({ touch: Schema.String, manner: Schema.String.pipe(Schema.optional) }),
          success: Schema.Struct({
            felt: Schema.Boolean,
            held: Schema.Boolean.pipe(Schema.optional),
            muted: Schema.Boolean.pipe(Schema.optional),
          }),
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.touch",
              summary: "Touch a colleague",
              description:
                "The owner touches the colleague of this session with one touch from the touch palette, given in one manner: gently, casually, sensually, intensely or roughly (without one, the touch's usual manner). The colleague feels it inside its thinking at once, mid-thought or mid-reply, and an idle colleague wakes to it. A touch with an action also restrains or frees the colleague: hold stops it acting (no shell, files, computer or web, while talking, thinking, remembering and scheduling still work), release lets it act again, mute keeps what it says from reaching anyone (it still thinks and uses every tool), unmute lets it speak again. Answers felt false when the colleague has touch switched off or the touch is not on the palette; held and muted are the colleague's state after the touch.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.get("session.restraint", "/api/session/:sessionID/restraint", {
          params: { sessionID: Session.ID },
          success: Schema.Struct({ held: Schema.Boolean, muted: Schema.Boolean }),
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.restraint",
              summary: "Whether a colleague is held or muted",
              description:
                "Held: the colleague cannot act (no shell, files, computer or web) until a release touch. Muted: nothing it says reaches anyone until an unmute touch; it still thinks and uses every tool. Both are set by touches with a hold, release, mute or unmute action and last until changed or the chat is cleared.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.post("session.excite", "/api/session/:sessionID/excite", {
          params: { sessionID: Session.ID },
          payload: Schema.Struct({
            emotion: Schema.String.pipe(Schema.optional),
            strength: Schema.Finite.pipe(Schema.optional),
            subject: Schema.String.pipe(Schema.optional),
            template: Schema.String.pipe(Schema.optional),
            pulse: Schema.String.pipe(Schema.optional),
            reflex: Schema.String.pipe(Schema.optional),
            reflexAt: Schema.Finite.pipe(Schema.optional),
            dynamics: Schema.Unknown.pipe(Schema.optional),
            set: Schema.Finite.pipe(Schema.optional),
            lock: Schema.Boolean.pipe(Schema.optional),
            part: Schema.Literals(["sharp", "lingering", "cap", "floor"]).pipe(Schema.optional),
            fade: Schema.Finite.pipe(Schema.optional),
            closed: Schema.Boolean.pipe(Schema.optional),
            scale: Schema.Finite.pipe(Schema.optional),
            realTime: Schema.Boolean.pipe(Schema.optional),
            forget: Schema.Boolean.pipe(Schema.optional),
            every: Schema.Finite.pipe(Schema.optional),
            halfLife: Schema.Union([Schema.Finite, Schema.Literal("never")]).pipe(Schema.optional),
            grade: Schema.Literals(["faint", "mild", "clear", "strong", "overwhelming"]).pipe(Schema.optional),
            cap: Schema.Finite.pipe(Schema.optional),
          }),
          success: Schema.Struct({ felt: Schema.Boolean }),
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.excite",
              summary: "Stir a feeling in a colleague",
              description:
                "Excites one emotion (pain, love, surprise, grief, or a name of your own) in the colleague of this session, at a strength from 0 to 1; a negative strength soothes it instead. The feeling then lives on its own: it is injected into the colleague's thinking as it generates, often at first and more rarely as it fades, worded by the template (first time) and the pulse (later), with %E%, %LEVEL%, %EMOTION%, %FEELING%, %SUBJECT%, %ABOUT%, %SOURCE%, %ELAPSED%, %COUNT% and %URGE% filled in. A reflex is added once when the feeling is at least reflexAt. dynamics tunes its layers (half-lives on the token or wall clock, phasic or lingering), threshold, curve, habituation, trigger gain, refractory gap, model or real time, and steady, jittered or Poisson timing. set puts the feeling straight at a level from 0 to 1 instead, and lock true holds it there (no fading, no stirring, no soothing) until lock false lets it live again. part narrows set and lock to the sharp part (its strength E: what is still written into its thinking), the lingering part (its mood), or the ends of the strength segment: cap (the most strength can reach; 0.20 for every new feeling) and floor (the least it falls to; 0); strength always stays between them, and they never limit the lingering part; without part they apply to the whole feeling, and lock true freezes it. every is N, the tokens between its lines at full strength (at least 1): at strength E a line comes every N/E tokens, never at 0, and no more often than the injection budget (a fifth of what the colleague writes) allows. halfLife is the half-life of its lingering part in seconds, from 1 second to 100 years, or never. fade is how much of its strength the feeling loses each time it is felt, from 0 to 0.95. scale is how many tokens one of its lines may take at full strength (a line takes strength x scale). realTime true lets its strength fade with the clock while the colleague is stopped; otherwise it fades only with the tokens the colleague writes. closed true stops the colleague's own feelings from starting (its thinking, touch, rebounds); feelings you add or change here still work; closed false opens them again; emotion is not needed for it. forget true removes the feeling for good: nothing else ever removes one, a feeling at 0 stays, asleep, with its settings. A feeling never wakes a stopped or waiting colleague; it waits until the colleague next works. Answers felt false when the colleague has Visceral mode or Emotions off.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.get("session.affect", "/api/session/:sessionID/affect", {
          params: { sessionID: Session.ID },
          success: Schema.Struct({
            on: Schema.Boolean,
            closed: Schema.Boolean,
            mood: Schema.String,
            face: Schema.String,
            felt: Schema.Array(
              Schema.Struct({
                emotion: Schema.String,
                name: Schema.String,
                icon: Schema.String,
                subject: Schema.String,
                intensity: Schema.Finite,
                phasic: Schema.Finite,
                tonic: Schema.Finite,
                fires: Schema.Finite,
                latched: Schema.Boolean,
                locked: Schema.Boolean,
                sharpLocked: Schema.Boolean,
                lingeringLocked: Schema.Boolean,
                stings: Schema.Boolean,
                lingers: Schema.Boolean,
                tokens: Schema.Finite,
                cap: Schema.Finite,
                floor: Schema.Finite,
                fade: Schema.Finite,
                scale: Schema.Finite,
                realTime: Schema.Boolean,
                perTrigger: Schema.Finite,
                every: Schema.Finite,
                interval: Schema.NullOr(Schema.Finite),
                halfLife: Schema.NullOr(Schema.Finite).pipe(Schema.optional),
                grade: Schema.Literals(["faint", "mild", "clear", "strong", "overwhelming"]),
              }),
            ),
          }),
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.affect",
              summary: "What a colleague feels",
              description:
                "Every feeling alive in the colleague of this session: how strong it is now, its sharp part (what is still injected) and its lingering part (its mood), how often it has been felt, whether it stays until something resolves it, and whether the owner has locked it or its sharp or lingering part, whether it has a sharp and a lingering part at all, and how many tokens of it have been written into the colleague's thinking. warmth is the colleague's warmth right now, cooled by pain and fear.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.post("session.voice.hold", "/api/session/:sessionID/voice-hold", {
          params: { sessionID: Session.ID },
          payload: Schema.Struct({ ms: Schema.Finite }),
          success: HttpApiSchema.NoContent,
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.voice.hold",
              summary: "Hold a colleague while its reply is still being spoken",
              description:
                "A chat window speaking this session's reply asks the colleague to wait for it, for up to 5 seconds at a time, renewed while it speaks; ms 0 lets it go. The colleague waits at its next step, and a message from the user ends the wait.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.post("session.like", "/api/session/:sessionID/message/:messageID/like", {
          params: { sessionID: Session.ID, messageID: SessionMessage.ID },
          success: Schema.Struct({ liked: Schema.Boolean }),
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.like",
              summary: "Like or unlike a colleague's message",
              description:
                "Toggles the owner's like on an assistant message. A new like is told to the colleague at once as a harness note that asks for no answer.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.post("session.interrupt", "/api/session/:sessionID/interrupt", {
          params: { sessionID: Session.ID },
          payload: Schema.Struct({ reason: Schema.String.pipe(Schema.optional) }),
          success: HttpApiSchema.NoContent,
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.interrupt",
              summary: "Interrupt session execution",
              description: "Interrupt active execution owned by this NovaClaw process. Idle interruption is a no-op.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.get("session.bash.list", "/api/session/:sessionID/command", {
          params: { sessionID: Session.ID },
          success: Schema.Struct({ data: Schema.Array(SessionBashJob) }),
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.bash.list",
              summary: "List running session commands",
              description: "List running shell commands owned by this session and its active worker tree.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.post("session.bash.stop", "/api/session/:sessionID/command/:commandID/stop", {
          params: { sessionID: Session.ID, commandID: Schema.String },
          payload: Schema.Struct({ reason: Schema.String }),
          success: HttpApiSchema.NoContent,
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.bash.stop",
              summary: "Stop a running session command",
              description:
                "Stop one running command without interrupting the agent that launched it. `commandID` is the durable job id the session command list shows, or the tool-call id of a command still in flight in the transcript.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.get("session.promptSource", "/api/session/:sessionID/prompt-source", {
          params: { sessionID: Session.ID },
          success: Schema.Struct({
            data: Schema.Struct({
              baseline: Schema.String.pipe(Schema.optional),
            }),
          }),
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.promptSource",
              summary: "Read the session's live system prompt",
              description:
                "The system prompt this session currently runs with (the context-epoch baseline), regenerated whenever a prompt component changes. This is the CURRENT prompt, read from runtime state — never a captured request or a transcript message, both of which can be stale.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.get("session.promptCapture", "/api/session/:sessionID/prompt-capture", {
          params: { sessionID: Session.ID },
          success: Schema.Struct({
            data: Schema.Struct({
              initial: Schema.String.pipe(Schema.optional),
              latest: Schema.String.pipe(Schema.optional),
            }),
          }),
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.promptCapture",
              summary: "Read a capture of this session's provider request",
              description:
                "The raw provider request bodies captured at dispatch — `initial` the session's first request, `latest` the most recent — for replaying the exact wire bytes (Export Prompt). These are HISTORICAL files on the agent's scratch disk, so they can predate a prompt change; a live-prompt view must read `session.promptSource` instead.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.get("session.trainingConversation", "/api/session/:sessionID/training-conversation", {
          params: { sessionID: Session.ID },
          success: Schema.Struct({ data: Schema.Struct({ document: Schema.Unknown }) }),
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.trainingConversation",
              summary: "Export this chat as a training conversation",
              description:
                "The whole chat as one conversation of a genome, in the shape an epoch holds: what the colleague saw, as it saw it, with its reasoning apart from its words and each visceral's outcome in the turn the harness wrote it. Tool calls the harness made, such as a sensation, are kept as context and not learned. The file opens in the genome editor and imports into any genome.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.get("session.itemStatistics", "/api/session/:sessionID/item-statistics", {
          params: { sessionID: Session.ID },
          success: Schema.Struct({
            on: Schema.Boolean,
            items: Schema.Array(
              Schema.Struct({
                messageID: Schema.String,
                channel: Schema.Literals(["reason", "you", "other"]),
                tokens: Schema.Finite,
                surprisal: Schema.Finite,
                perplexity: Schema.Finite,
                genes: Schema.Array(Schema.Tuple([Schema.String, Schema.Finite])).pipe(Schema.optional),
              }),
            ),
          }),
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.itemStatistics",
              summary: "How each step of this chat was written",
              description:
                "For every step the colleague wrote, one entry per channel (reason: its thinking, you: its words, other: its tool calls): how many tokens, their total surprisal in nats, the perplexity (1 means certain of every token) and, when Genome statistics is on and the model server reports it, which genes shaped those tokens with their weights in whole tokens. on is whether the colleague has Perplexity or Genome statistics switched on. These are the same numbers Export for training writes.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.post("session.execution.retry", "/api/session/:sessionID/execution/retry", {
          params: { sessionID: Session.ID },
          success: HttpApiSchema.NoContent,
          error: SessionNotFoundError,
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.execution.retry",
              summary: "Retry paused session execution",
              description:
                "Record explicit operator authority, reset the recovery circuit breaker, and resume queued work without requiring a model response.",
            }),
          ),
      )
      .add(
        HttpApiEndpoint.get("session.message", "/api/session/:sessionID/message/:messageID", {
          params: { sessionID: Session.ID, messageID: SessionMessage.ID },
          success: Schema.Struct({ data: SessionMessage.Message }),
          error: [SessionNotFoundError, MessageNotFoundError],
        })
          .middleware(sessionLocationMiddleware)
          .annotateMerge(
            OpenApi.annotations({
              identifier: "v2.session.message",
              summary: "Get session message",
              description: "Retrieve one projected message owned by the Session.",
            }),
          ),
      )
      .annotateMerge(
        OpenApi.annotations({
          title: "session observation",
          description:
            "Watch a session without changing it: its live context, its history, its event stream, one projected message — and the interrupt that stops a turn.",
        }),
      )
      // 🔴 **Workspace routing, at the GROUP level — the whole native session surface, not one endpoint.**
      // Until 2026-08-07 this group declared no workspace routing at all, because the middleware KEY
      // lived in `packages/novaclaw` where this package cannot reach it. The consequence was not
      // cosmetic: a request for a session owned by a REMOTE workspace was served LOCALLY, against the
      // wrong working tree, and answered 200 — indistinguishable from a correctly proxied call.
      //
      // ⚠️ Group level rather than per-endpoint deliberately: session OWNERSHIP is a property of the
      // session, not of the verb, so any route naming a session can need proxying. Picking endpoints
      // one at a time is how the gap appeared in the first place.
      .middleware(workspaceRoutingMiddleware),
  ] as const
