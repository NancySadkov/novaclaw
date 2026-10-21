export * as SessionV2 from "./session"
export * from "./session/schema"

import { DateTime, Duration, Effect, Layer, Schedule, Schema, Context, Stream } from "effect"
import { ListAnchor } from "@novaclaw/schema/session"
import { SessionFeature } from "@novaclaw/schema/session-feature"
import { Log } from "@novaclaw/schema/log"
import { and, asc, desc, eq, gt, isNull, like, lt, lte, or, type SQL } from "drizzle-orm"
import { ProjectV2 } from "./project"
import { WorkspaceV2 } from "./workspace"
import { ModelV2 } from "./model"
import { ProviderV2 } from "./provider"
import { forkSessionConfig, type SessionConfig, type StrictOverride } from "./session/config-resolve"
import { SessionConfigColumns } from "./session/config-columns"
import { Location } from "./location"
import { ColleagueStall } from "./session/colleague-stall"
import { SessionMessage } from "./session/message"
import { Prompt } from "./session/prompt"
import { PromptInput } from "@novaclaw/schema/prompt-input"
import { EventV2 } from "./event"
import { Database } from "./database/database"
import { SessionProjector } from "./session/projector"
import { SessionMessageTable, SessionTable } from "./session/sql"
import { SessionSchema } from "./session/schema"
import { AbsolutePath, PositiveInt, RelativePath } from "./schema"
import { AgentV2 } from "./agent"
import { ProjectOfficerTable, WorkProjectTable } from "./work-project/sql"
import { AgentRetirement } from "./agent/retirement"
import { AgentCoordinationEvent } from "@novaclaw/schema/agent-coordination-event"
import { Coordination } from "./coordination"
import { SessionRecordEvent } from "@novaclaw/schema/session-record-event"
import { InstallationVersion } from "./installation/version"
import { Slug } from "./util/slug"
import path from "path"
import { fromRow } from "./session/info"
import { SessionHistory } from "./session/history"
import { JhStore } from "./jh/store"
import { SessionRunner } from "./session/runner/index"
import { SessionScheduler } from "./session/scheduler"
import { SessionStore } from "./session/store"
import { SessionCompactionRequest } from "./session/compaction-request"
import { SessionBootRecovery } from "./session/boot-recovery"
import { SessionExecution } from "./session/execution"
import { SessionJoin } from "./session/join"
import { SessionExecutionAttempt } from "./session/execution-attempt"
import { SessionRunCoordinator } from "./session/run-coordinator"
import { makeGlobalNode } from "./effect/app-node"
import { LocationServiceMap } from "./location-service-map"
import { MessageDecodeError } from "./session/error"
import { SessionMessageRead } from "./session/message-read"
import { SessionEvent } from "./session/event"
import { SessionInput } from "./session/input"
import { Snapshot } from "./snapshot"
import { SessionRevert } from "./session/revert"
import { SessionPatch } from "./session/patch"
import { SessionTitle } from "./session/title"
import { Revert } from "@novaclaw/schema/revert"
import { FSUtil } from "./fs-util"
import { SessionDurable } from "@novaclaw/schema/durable-event-manifest"
import { Config } from "./config"
import { SettingsConfigStore } from "./settings-config-store"
import { CommandV2 } from "./command"
import { ExternalCommandSource } from "./command/external-command-source"
import { SessionRead } from "./session/read"
import { moveArchivedToHistory } from "./session/rekey"
import { SessionSpawner } from "./session/spawner"
import { SessionTodo } from "./session/todo"
import { BashJobs, KillRelayService } from "./tool/bash-jobs"
import { AppProcess } from "./process"
import { Shell } from "./shell"
import { ChildProcess } from "effect/unstable/process"
import { Identifier } from "./id/id"
import { AgentConfigStore } from "./agent-config-store"
import { AgentWorkspace } from "./agent/workspace"
import { Scratch } from "./scratch"

const SHELL_MAX_OUTPUT_BYTES = 1024 * 1024

const COMMAND_ARGS_REGEX = /(?:\[Image\s+\d+\]|"[^"]*"|'[^']*'|[^\s"']+)/gi
const COMMAND_PLACEHOLDER_REGEX = /\$(\d+)/g
const COMMAND_QUOTE_TRIM_REGEX = /^["']|["']$/g
const COMMAND_BASH_REGEX = /!`([^`]+)`/g

export function expandCommandTemplate(template: string, argumentsRaw: string): string {
  const raw = argumentsRaw.match(COMMAND_ARGS_REGEX) ?? []
  const args = raw.map((arg) => arg.replace(COMMAND_QUOTE_TRIM_REGEX, ""))
  const placeholders = template.match(COMMAND_PLACEHOLDER_REGEX) ?? []
  let last = 0
  for (const item of placeholders) {
    const value = Number(item.slice(1))
    if (value > last) last = value
  }
  const withArgs = template.replaceAll(COMMAND_PLACEHOLDER_REGEX, (_, index) => {
    const position = Number(index)
    const argIndex = position - 1
    if (argIndex >= args.length) return ""
    return position === last ? args.slice(argIndex).join(" ") : args[argIndex]
  })
  const usesArgumentsPlaceholder = template.includes("$ARGUMENTS")
  let out = withArgs.replaceAll("$ARGUMENTS", argumentsRaw)
  if (placeholders.length === 0 && !usesArgumentsPlaceholder && argumentsRaw.trim()) out = out + "\n\n" + argumentsRaw
  return out.trim()
}

export const RevertState = Revert.State
export type RevertState = Revert.State


export { ListAnchor }

const ListInputBase = {
  workspaceID: WorkspaceV2.ID.pipe(Schema.optional),
  search: Schema.String.pipe(Schema.optional),
  limit: PositiveInt.pipe(Schema.optional),
  order: Schema.Literals(["asc", "desc"]).pipe(Schema.optional),
  anchor: ListAnchor.pipe(Schema.optional),
  roots: Schema.Boolean.pipe(Schema.optional),
}

const ListDirectoryInput = Schema.Struct({
  ...ListInputBase,
  directory: AbsolutePath,
})

const ListUnderInput = Schema.Struct({
  ...ListInputBase,
  under: AbsolutePath,
})

const ListAllInput = Schema.Struct(ListInputBase)

export const ListInput = Schema.Union([ListDirectoryInput, ListUnderInput, ListAllInput])
export type ListInput = typeof ListInput.Type

type CreateInput = {
  id?: SessionSchema.ID
  parentID?: SessionSchema.ID
  agent?: AgentV2.ID
  model?: ModelV2.Ref
  device?: string
  controlBinding?: string
  type?: "interactive" | "sub-agent" | "goal-oriented"
  priority?: number
  permissionMode?: "plan" | "ask" | "surgical" | "bypass" | "yolo"
  responder?: SessionSchema.Info["responder"]
  strict?: StrictOverride
  introspection?: boolean
  quality?: boolean
  affective?: boolean
  thinkingBudget?: SessionSchema.Info["thinkingBudget"]
  surgicalEdits?: boolean
  askBeforeChanges?: boolean
  safeMode?: boolean
  contextBudget?: boolean
  shortChat?: boolean
  location: Location.Ref
  title?: string
  metadata?: Record<string, unknown>
  openingPrompt?: SessionRecordEvent.OpeningPrompt
}

type CreateInputCarriesEveryConfigField = keyof SessionConfig extends keyof CreateInput
  ? true
  : ["CreateInput is missing", Exclude<keyof SessionConfig, keyof CreateInput>]
const _createInputCarriesEveryConfigField: CreateInputCarriesEveryConfigField = true
void _createInputCarriesEveryConfigField

type CompactInput = {
  sessionID: SessionSchema.ID
  prompt?: Prompt
}

type CommandInput = {
  sessionID: SessionSchema.ID
  command: string
  arguments: string
  id?: SessionMessage.ID
}

type CommandResult =
  | { readonly type: "prompt"; readonly admitted: SessionInput.Admitted }
  | { readonly type: "subtask"; readonly childID: SessionSchema.ID }

export class NotFoundError extends Schema.TaggedErrorClass<NotFoundError>()("Session.NotFoundError", {
  sessionID: SessionSchema.ID,
}) {}

export class RestoreUnavailableError extends Schema.TaggedErrorClass<RestoreUnavailableError>()(
  "Session.RestoreUnavailableError",
  {
    sessionID: SessionSchema.ID,
    reason: Schema.String,
  },
) {}

export class OwnerRequiredError extends Schema.TaggedErrorClass<OwnerRequiredError>()("Session.OwnerRequiredError", {
  reason: Schema.String,
}) {}

export class OperationUnavailableError extends Schema.TaggedErrorClass<OperationUnavailableError>()(
  "Session.OperationUnavailableError",
  {
    operation: Schema.Literals(["move", "shell", "switchAgent", "compact", "wait"]),
  },
) {}

export { ContextSnapshotDecodeError, MessageDecodeError } from "./session/error"

export class PromptConflictError extends Schema.TaggedErrorClass<PromptConflictError>()("Session.PromptConflictError", {
  sessionID: SessionSchema.ID,
  messageID: SessionMessage.ID,
}) {}


export const MessageNotFoundError = SessionRevert.MessageNotFoundError
export type MessageNotFoundError = SessionRevert.MessageNotFoundError

export type Error = NotFoundError | MessageDecodeError | OperationUnavailableError | PromptConflictError

export type SpawnAt =
  | (SessionSpawner.SpawnInput & { readonly parentID: SessionSchema.ID; readonly location?: never })
  | (SessionSpawner.SpawnInput & { readonly parentID?: undefined; readonly location: Location.Ref })

export interface Interface {
  readonly list: (input?: ListInput) => Effect.Effect<SessionSchema.Info[]>
  readonly create: (input: CreateInput) => Effect.Effect<SessionSchema.Info, OwnerRequiredError>
  readonly spawn: (input: SpawnAt) => Effect.Effect<SessionSpawner.SpawnResult, NotFoundError | OwnerRequiredError>
  readonly get: (sessionID: SessionSchema.ID) => Effect.Effect<SessionSchema.Info, NotFoundError>
  readonly messages: (input: {
    sessionID: SessionSchema.ID
    limit?: number
    order?: "asc" | "desc"
    cursor?: {
      id: SessionMessage.ID
      direction: "previous" | "next"
    }
  }) => Effect.Effect<SessionMessage.Message[], NotFoundError | MessageDecodeError>
  readonly message: (input: {
    sessionID: SessionSchema.ID
    messageID: SessionMessage.ID
  }) => Effect.Effect<SessionMessage.Message | undefined>
  readonly context: (
    sessionID: SessionSchema.ID,
  ) => Effect.Effect<SessionMessage.Message[], NotFoundError | MessageDecodeError>
  readonly events: (input: {
    sessionID: SessionSchema.ID
    after?: number
  }) => Stream.Stream<SessionEvent.DurableEvent, NotFoundError>
  readonly history: (input: {
    sessionID: SessionSchema.ID
    after?: number
    limit: number
  }) => Effect.Effect<{ events: ReadonlyArray<SessionEvent.DurableEvent>; hasMore: boolean }, NotFoundError>
  readonly switchAgent: (input: {
    sessionID: SessionSchema.ID
    agent: string
  }) => Effect.Effect<void, NotFoundError | OperationUnavailableError>
  readonly switchModel: (input: {
    sessionID: SessionSchema.ID
    model: ModelV2.Ref | null
  }) => Effect.Effect<void, NotFoundError>
  readonly switchResponder: (input: {
    sessionID: SessionSchema.ID
    responder: "nova" | "operator"
  }) => Effect.Effect<void, NotFoundError>
  readonly switchMode: (input: {
    sessionID: SessionSchema.ID
    permissionMode: "plan" | "ask" | "surgical" | "bypass" | "yolo"
  }) => Effect.Effect<void, NotFoundError>
  readonly switchStrict: (input: {
    sessionID: SessionSchema.ID
    strict: StrictOverride | null
  }) => Effect.Effect<void, NotFoundError>
  readonly switchFeature: (input: {
    sessionID: SessionSchema.ID
    feature: SessionFeature.Name
    enabled: boolean | null
  }) => Effect.Effect<void, NotFoundError>
  readonly switchType: (input: {
    sessionID: SessionSchema.ID
    type: "interactive" | "sub-agent" | "goal-oriented"
  }) => Effect.Effect<void, NotFoundError>
  readonly setTitle: (input: { sessionID: SessionSchema.ID; title: string }) => Effect.Effect<void, NotFoundError>
  readonly setMetadata: (input: {
    sessionID: SessionSchema.ID
    metadata: Record<string, unknown>
  }) => Effect.Effect<void, NotFoundError>
  readonly setArchived: (input: { sessionID: SessionSchema.ID; time?: number }) => Effect.Effect<void, NotFoundError>
  readonly restore: (input: {
    sessionID: SessionSchema.ID
    agent: AgentV2.ID
  }) => Effect.Effect<void, NotFoundError | RestoreUnavailableError>
  readonly children: (sessionID: SessionSchema.ID) => Effect.Effect<SessionSchema.Info[], NotFoundError>
  readonly todos: (sessionID: SessionSchema.ID) => Effect.Effect<ReadonlyArray<SessionTodo.Info>, NotFoundError>
  readonly fork: (input: {
    sessionID: SessionSchema.ID
    messageID?: SessionMessage.ID
  }) => Effect.Effect<SessionSchema.Info, NotFoundError | MessageNotFoundError | MessageDecodeError>
  readonly remove: (sessionID: SessionSchema.ID) => Effect.Effect<void, NotFoundError>
  readonly prompt: (input: {
    id?: SessionMessage.ID
    sessionID: SessionSchema.ID
    prompt: PromptInput.Prompt
    delivery?: SessionInput.Delivery
    resume?: boolean
  }) => Effect.Effect<SessionInput.Admitted, NotFoundError | PromptConflictError>
  readonly cancelPrompt: (input: {
    sessionID: SessionSchema.ID
    messageID: SessionMessage.ID
  }) => Effect.Effect<boolean, NotFoundError>
  readonly shell: (input: {
    id?: EventV2.ID
    sessionID: SessionSchema.ID
    command: string
    resume?: boolean
  }) => Effect.Effect<SessionMessage.ID, NotFoundError>
  readonly command: (
    input: CommandInput,
  ) => Effect.Effect<CommandResult, NotFoundError | OperationUnavailableError | PromptConflictError>
  readonly compact: (input: CompactInput) => Effect.Effect<void, NotFoundError | OperationUnavailableError>
  readonly wait: (id: SessionSchema.ID) => Effect.Effect<void, NotFoundError | OperationUnavailableError>
  readonly active: Effect.Effect<ReadonlySet<SessionSchema.ID>>
  readonly resume: (sessionID: SessionSchema.ID) => Effect.Effect<void, NotFoundError | SessionRunner.RunError>
  readonly interrupt: (sessionID: SessionSchema.ID) => Effect.Effect<void>
  readonly revert: {
    readonly stage: (input: {
      sessionID: SessionSchema.ID
      messageID: SessionMessage.ID
      files?: boolean
    }) => Effect.Effect<Revert.State, NotFoundError | MessageNotFoundError | Snapshot.Error>
    readonly clear: (sessionID: SessionSchema.ID) => Effect.Effect<void, NotFoundError | Snapshot.Error>
    readonly commit: (sessionID: SessionSchema.ID) => Effect.Effect<void, NotFoundError>
  }
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/Session") {}

const liveRootFor = (db: Database.Interface["db"], agent: string) =>
  db
    .select()
    .from(SessionTable)
    .where(and(eq(SessionTable.agent, agent), isNull(SessionTable.parent_id), isNull(SessionTable.time_archived)))
    .orderBy(desc(SessionTable.time_updated))
    .get()
    .pipe(Effect.orDie)

const guardOneChat = (
  session: { readonly agent?: string | undefined; readonly parentID?: SessionSchema.ID | undefined },
  agent: string,
  sessionID: SessionSchema.ID,
  db: Database.Interface["db"],
) =>
  Effect.gen(function* () {
    if (session.agent === agent) return
    const live = yield* liveRootFor(db, agent)
    if (live && live.id !== String(sessionID) && session.parentID === undefined)
      return yield* new OperationUnavailableError({ operation: "switchAgent" })
  })

const defaultTitle = (input: CreateInput): string => {
  if (input.agent !== undefined && !AgentV2.POSTURE_IDS.has(input.agent)) return "New session"
  const folder = path.basename(input.location.directory).trim()
  return folder === "" ? "New session" : `New session in ${folder}`
}

export const createSessionRecord = (
  deps: {
    readonly db: Database.Interface["db"]
    readonly events: EventV2.Interface
    readonly projects: ProjectV2.Interface
    readonly store: SessionStore.Interface
  },
  input: CreateInput,
) =>
  Effect.gen(function* () {
    const { db, events, projects, store } = deps
    if (input.parentID === undefined && input.agent === undefined)
      return yield* new OwnerRequiredError({ reason: "A root session must name the agent it runs as." })
    if (input.agent !== undefined && AgentV2.RETIRED_ROLE_IDS.has(input.agent))
      return yield* new OwnerRequiredError({
        reason: `The internal role ${input.agent} has been removed. Choose an officer.`,
      })
    const colleagueRoot =
      input.parentID === undefined && input.agent !== undefined && !AgentV2.POSTURE_IDS.has(input.agent)
    const colleagueType = colleagueRoot ? (input.type ?? "interactive") : input.type
    const ensureColleagueLifecycle = (session: SessionSchema.Info) =>
      !colleagueRoot || session.type !== undefined
        ? Effect.succeed(session)
        : events
            .publish(SessionEvent.TypeSwitched, {
              sessionID: session.id,
              messageID: SessionMessage.ID.create(),
              timestamp: DateTime.makeUnsafe(Date.now()),
              sessionType: colleagueType!,
            })
            .pipe(
              Effect.andThen(store.get(session.id)),
              Effect.flatMap((repaired) =>
                repaired === undefined
                  ? Effect.die(`Session disappeared while repairing lifecycle: ${session.id}`)
                  : Effect.succeed(repaired),
              ),
            )
    const canonical = colleagueRoot ? SessionSchema.ID.make(`ses_${input.agent}`) : undefined
    const claimed = canonical === undefined ? undefined : yield* store.get(canonical)
    if (claimed !== undefined && claimed.time.archived === undefined) return yield* ensureColleagueLifecycle(claimed)
    if (canonical !== undefined && claimed?.time.archived !== undefined)
      yield* moveArchivedToHistory(db, claimed.id, SessionSchema.ID.create())
    const sessionID = colleagueRoot ? canonical! : (input.id ?? SessionSchema.ID.create())
    const recorded = yield* store.get(sessionID)
    if (recorded) return recorded
    if (colleagueRoot && input.agent !== undefined) {
      const live = yield* liveRootFor(db, input.agent)
      if (live) {
        const existing = yield* store.get(SessionSchema.ID.make(live.id))
        if (existing) return yield* ensureColleagueLifecycle(existing)
      }
    }
    const project = yield* projects.resolve(input.location.directory)
    const now =
      colleagueRoot && input.agent !== undefined
        ? yield* AgentRetirement.nextCreatedAt(db, input.agent, Date.now())
        : Date.now()
    const subpath = path.relative(project.directory, input.location.directory).replaceAll("\\", "/")
    const info = SessionSchema.Info.make({
      id: sessionID,
      parentID: input.parentID,
      slug: Slug.create(),
      version: InstallationVersion,
      location: Location.Ref.make({
        directory: input.location.directory,
        workspaceID: input.location.workspaceID ? WorkspaceV2.ID.make(input.location.workspaceID) : undefined,
      }),
      subpath: subpath ? RelativePath.make(subpath) : undefined,
      title: input.title ?? defaultTitle(input),
      metadata: input.metadata,
      ...SessionConfigColumns.configFromInput({ ...input, type: colleagueType }),
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: DateTime.makeUnsafe(now), updated: DateTime.makeUnsafe(now) },
    })
    const projected = yield* events
      .publish(
        SessionRecordEvent.Created,
        {
          sessionID,
          info,
          ...(input.openingPrompt === undefined ? {} : { openingPrompt: input.openingPrompt }),
        },
        { location: input.location },
      )
      .pipe(
        Effect.as({ type: "created" } as const),
        Effect.catchDefect((defect) => {
          if (!(defect instanceof SessionProjector.SessionAlreadyProjected)) {
            return Effect.die(defect)
          }
          return store
            .get(sessionID)
            .pipe(
              Effect.flatMap((session) =>
                session ? Effect.succeed({ type: "existing", session } as const) : Effect.die(defect),
              ),
            )
        }),
      )
    if (projected.type === "existing") return projected.session
    const created = yield* store.get(sessionID)
    if (!created) return yield* Effect.die(new NotFoundError({ sessionID }))
    return created
  })

export interface LiveChatDeps {
  readonly db: Database.Interface["db"]
  readonly events: EventV2.Interface
  readonly projects: ProjectV2.Interface
  readonly store: SessionStore.Interface
  readonly agentConfigs: AgentConfigStore.Interface
}

export const ensureLiveChat = (deps: LiveChatDeps, agent: AgentV2.ID): Effect.Effect<SessionSchema.ID | undefined> =>
  Effect.gen(function* () {
    const live = yield* liveRootFor(deps.db, agent)
    if (live !== undefined) return SessionSchema.ID.make(live.id)
    const layers = (yield* deps.agentConfigs.agents())[agent]
    if (layers === undefined && !AgentV2.isProtected(agent)) return undefined
    const configured = AgentConfigStore.fold(layers ?? [])
    const assignment = yield* deps.db
      .select({ directory: WorkProjectTable.directory })
      .from(ProjectOfficerTable)
      .innerJoin(WorkProjectTable, eq(ProjectOfficerTable.project_id, WorkProjectTable.id))
      .where(eq(ProjectOfficerTable.agent, agent))
      .get()
      .pipe(Effect.orDie)
    const directory = AgentWorkspace.folderFor({
      agentID: agent,
      directory: assignment?.directory ?? configured?.directory,
      shortChat: configured?.shortChat,
    })
    if (directory === Scratch.forAgent(agent)) yield* Effect.promise(() => Scratch.ensureForAgent(agent))
    const created = yield* createSessionRecord(
      { db: deps.db, events: deps.events, projects: deps.projects, store: deps.store },
      { agent, location: { directory: AbsolutePath.make(directory) } },
      // ⚠️ `OwnerRequiredError` is in `createSessionRecord`'s signature for the ROOT case that names
      // no agent (NC-SEC-020). This call always names one, so the branch cannot be taken and the
      // error is discharged rather than threaded: a caller that could be handed it would have no
      // wire shape for it, and the honest reading of "impossible" is a defect, not a 400.
    ).pipe(Effect.orDie)
    return created.id
  })

const resolveFiledChat = (
  deps: LiveChatDeps,
  target: SessionSchema.Info,
  requestedID: SessionSchema.ID,
): Effect.Effect<SessionSchema.ID> =>
  Effect.gen(function* () {
    const owner = target.agent
    if (owner !== undefined) {
      const live = yield* ensureLiveChat(deps, AgentV2.ID.make(owner))
      if (live !== undefined) return live
    }
    const governing = yield* ensureLiveChat(deps, AgentV2.DEFAULT_COLLEAGUE_ID)
    return governing ?? requestedID
  })
const SESSION_MESSAGE_PURGE_BATCH = 2_000

const purgeSessionMessages = (db: Database.Interface["db"], sessionID: SessionSchema.ID): Effect.Effect<void> =>
  Effect.gen(function* () {
    for (;;) {
      const batch = yield* db
        .select({ seq: SessionMessageTable.seq })
        .from(SessionMessageTable)
        .where(eq(SessionMessageTable.session_id, sessionID))
        .orderBy(asc(SessionMessageTable.seq))
        .limit(SESSION_MESSAGE_PURGE_BATCH)
        .all()
        .pipe(Effect.orDie)
      if (batch.length === 0) break
      const last = batch[batch.length - 1]!.seq
      yield* db
        .delete(SessionMessageTable)
        .where(and(eq(SessionMessageTable.session_id, sessionID), lte(SessionMessageTable.seq, last)))
        .run()
        .pipe(Effect.orDie)
      yield* Effect.yieldNow
    }
  }).pipe(Effect.orDie)

const sessionTreeIDs = (
  db: Database.Interface["db"],
  first: SessionSchema.ID,
): Effect.Effect<SessionSchema.ID[]> =>
  Effect.gen(function* () {
    const ids: SessionSchema.ID[] = [first]
    const seen = new Set<string>([String(first)])
    for (let index = 0; index < ids.length; index++) {
      const children = yield* db
        .select({ id: SessionTable.id })
        .from(SessionTable)
        .where(eq(SessionTable.parent_id, ids[index]!))
        .all()
        .pipe(Effect.orDie)
      for (const child of children) {
        if (seen.has(child.id)) continue
        seen.add(child.id)
        ids.push(child.id)
      }
    }
    return ids
  })

export const removeSessionRecord = (
  deps: {
    readonly db: Database.Interface["db"]
    readonly events: EventV2.Interface
    readonly interrupt?: (sessionID: SessionSchema.ID) => Effect.Effect<void>
    readonly evict?: (sessionID: SessionSchema.ID) => Effect.Effect<void>
    readonly stopShells?: (sessionIDs: readonly string[], reason: string) => Effect.Effect<number>
  },
  sessionID: SessionSchema.ID,
): Effect.Effect<void, NotFoundError> =>
  Effect.gen(function* () {
    const { db, events } = deps
    const row = yield* db.select().from(SessionTable).where(eq(SessionTable.id, sessionID)).get().pipe(Effect.orDie)
    if (!row) return yield* new NotFoundError({ sessionID })
    if (deps.interrupt) yield* deps.interrupt(sessionID)
    if (deps.evict) yield* deps.evict(sessionID)
    if (deps.stopShells) yield* deps.stopShells(yield* sessionTreeIDs(db, sessionID), "The chat was cleared.")
    yield* JhStore.purgeSession(db, sessionID)
    const children = yield* db
      .select({ id: SessionTable.id })
      .from(SessionTable)
      .where(eq(SessionTable.parent_id, sessionID))
      .all()
      .pipe(Effect.orDie)
    for (const child of children) {
      yield* removeSessionRecord(deps, child.id).pipe(Effect.catchTag("Session.NotFoundError", () => Effect.void))
    }
    const location = Location.Ref.make({
      directory: AbsolutePath.make(row.directory),
      workspaceID: row.workspace_id ?? undefined,
    })
    if (
      row.parent_id === null &&
      row.time_archived === null &&
      row.agent &&
      !AgentV2.POSTURE_IDS.has(AgentV2.ID.make(row.agent))
    ) {
      yield* Coordination.remove(db, row.agent)
      yield* events.publish(AgentCoordinationEvent.Removed, { agent: row.agent }, { location })
    }
    yield* purgeSessionMessages(db, sessionID)
    const deletedInfo = fromRow(row)
    yield* events.publish(
      SessionRecordEvent.Deleted,
      {
        sessionID,
        info: SessionSchema.Info.make({
          ...deletedInfo,
          ...(deletedInfo.summary ? { summary: { ...deletedInfo.summary, diffs: undefined } } : {}),
        }),
      },
      { location },
    )
    yield* events.remove(sessionID)
  })

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const database = yield* Database.Service
    const db = database.db
    const events = yield* EventV2.Service
    const projects = yield* ProjectV2.Service
    const execution = yield* SessionExecution.Service
    const attempts = yield* SessionExecutionAttempt.Service
    const scheduler = yield* SessionScheduler.Service
    const store = yield* SessionStore.Service
    const agentConfigs = yield* AgentConfigStore.Service
    const locations = yield* LocationServiceMap.Service
    const compactionRequests = yield* SessionCompactionRequest.Service
    const shellKillRelay = yield* KillRelayService
    yield* (yield* SessionRunCoordinator.Wake).attach(execution.wake)
    yield* SessionBootRecovery.start({
      db,
      store,
      attempts,
      execution,
    })
    yield* SessionProjector.settleInterruptedCompactions(db)
    const isDurableSessionEvent = Schema.is(SessionEvent.Durable)
    const decode = SessionMessageRead.decodeRow

    const patchRecord = (
      sessionID: SessionSchema.ID,
      merge: (info: SessionSchema.Info) => SessionSchema.Info | undefined,
    ): Effect.Effect<void, NotFoundError> =>
      Effect.gen(function* () {
        const found = yield* SessionPatch.patchSessionRecord({ db, events }, sessionID, merge)
        if (!found) return yield* new NotFoundError({ sessionID })
      })

    const stopSessionTreeShells = (sessionIDs: readonly string[], reason: string) =>
      Effect.gen(function* () {
        let stopped = 0
        for (const id of sessionIDs) stopped += yield* shellKillRelay.stopOwner(id, reason)
        yield* BashJobs.interruptSessions(db, sessionIDs)
        return stopped
      })
    const removeRecord = (sessionID: SessionSchema.ID): Effect.Effect<void, NotFoundError> =>
      removeSessionRecord(
        {
          db,
          events,
          interrupt: (id) => Effect.uninterruptible(execution.interrupt(id)),
          evict: (id) => scheduler.evict(id),
          stopShells: (ids, reason) => stopSessionTreeShells(ids, reason),
        },
        sessionID,
      )

    const result = Service.of({
      create: Effect.fn("V2Session.create")(function* (input) {
        const colleague =
          input.parentID === undefined && input.agent !== undefined && !AgentV2.POSTURE_IDS.has(input.agent)
            ? AgentConfigStore.fold((yield* agentConfigs.agents())[input.agent] ?? [])
            : undefined
        const type =
          input.type ??
          (AgentV2.operationModeOf(colleague) === "interactive"
            ? "interactive"
            : AgentV2.operationModeOf(colleague) === "unattended"
              ? "goal-oriented"
              : undefined)
        return yield* createSessionRecord({ db, events, projects, store }, { ...input, type })
      }),
      spawn: Effect.fn("V2Session.spawn")(function* (input) {
        const at = input.parentID === undefined ? input.location : (yield* result.get(input.parentID)).location
        return yield* SessionSpawner.Service.pipe(
          Effect.flatMap((spawner) => spawner.spawn(input)),
          Effect.provide(locations.get(at)),
        )
      }),
      get: Effect.fn("V2Session.get")(function* (sessionID) {
        const session = yield* store.get(sessionID)
        if (!session) return yield* new NotFoundError({ sessionID })
        return session
      }),
      list: Effect.fn("V2Session.list")((input = {}) => SessionRead.list(db, input)),
      messages: Effect.fn("V2Session.messages")(function* (input) {
        yield* result.get(input.sessionID)
        return yield* SessionMessageRead.list(db, input)
      }),
      message: Effect.fn("V2Session.message")(function* (input) {
        const stored = yield* store.message(input.messageID)
        return stored?.sessionID === input.sessionID ? stored.message : undefined
      }),
      context: Effect.fn("V2Session.context")(function* (sessionID) {
        yield* result.get(sessionID)
        return yield* store.context(sessionID)
      }),
      events: (input) =>
        Stream.unwrap(
          result
            .get(input.sessionID)
            .pipe(Effect.as(events.durable({ aggregateID: input.sessionID, after: input.after }))),
        ).pipe(Stream.filter((event): event is SessionEvent.DurableEvent => isDurableSessionEvent(event))),
      history: Effect.fn("V2Session.history")(function* (input) {
        yield* result.get(input.sessionID)
        return yield* EventV2.readAggregate(db, {
          ...input,
          aggregateID: input.sessionID,
          manifest: SessionDurable,
        })
      }),
      prompt: Effect.fn("V2Session.prompt")((input) =>
        Effect.uninterruptible(
          Effect.gen(function* () {
            const target = yield* result.get(input.sessionID)
            const at =
              target.time.archived === undefined
                ? input.sessionID
                : yield* resolveFiledChat({ db, events, projects, store, agentConfigs }, target, input.sessionID)
            const prompt = resolvePrompt(input.prompt)
            const messageID = input.id ?? SessionMessage.ID.create()
            const delivery = input.delivery ?? "queue"
            const expected = { sessionID: at, messageID, prompt, delivery }
            const admitted = yield* SessionInput.admit(db, events, {
              id: messageID,
              sessionID: at,
              prompt,
              delivery,
            }).pipe(
              Effect.catchDefect((defect) =>
                defect instanceof SessionInput.LifecycleConflict
                  ? new PromptConflictError({ sessionID: at, messageID })
                  : Effect.die(defect),
              ),
            )
            if (!SessionInput.equivalent(admitted, expected))
              return yield* new PromptConflictError({ sessionID: at, messageID })
            if (input.resume !== false) yield* execution.wake(admitted.sessionID)
            return admitted
          }),
        ),
      ),
      cancelPrompt: Effect.fn("V2Session.cancelPrompt")(function* (input) {
        yield* result.get(input.sessionID)
        return yield* SessionInput.cancel(db, events, input.sessionID, input.messageID)
      }),
      shell: Effect.fn("V2Session.shell")(function* (input) {
        const session = yield* result.get(input.sessionID)
        const messageID = SessionMessage.ID.create()
        const callID = Identifier.ascending("tool")
        yield* events.publish(SessionEvent.Shell.Started, {
          sessionID: input.sessionID,
          messageID,
          callID,
          command: input.command,
          timestamp: yield* DateTime.now,
        })
        let settled = false
        const end = (output: string) =>
          Effect.suspend(() => {
            if (settled) return Effect.void
            settled = true
            return Effect.gen(function* () {
              yield* events.publish(SessionEvent.Shell.Ended, {
                sessionID: input.sessionID,
                callID,
                output,
                timestamp: yield* DateTime.now,
              })
            })
          })
        const cycle = Effect.gen(function* () {
          const output = yield* Effect.gen(function* () {
            const loc = yield* Location.Service
            const appProcess = yield* AppProcess.Service
            const shellPath = Shell.preferred()
            const command = ChildProcess.make(shellPath, Shell.args(shellPath, input.command, loc.directory), {
              cwd: loc.directory,
              extendEnv: true,
              env: { ...Shell.toolchainEnv(shellPath), TERM: "dumb" },
              stdin: "ignore",
              forceKillAfter: Duration.seconds(3),
            })
            const run = yield* appProcess.run(command, {
              combineOutput: true,
              maxOutputBytes: SHELL_MAX_OUTPUT_BYTES,
            })
            return run.output?.toString("utf8") ?? ""
          }).pipe(
            Effect.provide(locations.get(session.location)),
            Effect.provide(AppProcess.defaultLayer),
            Effect.orDie,
          )
          yield* end(output)
          return messageID
        })
        return yield* cycle.pipe(Effect.onExit(() => end("").pipe(Effect.ignore)))
      }),
      command: Effect.fn("V2Session.command")(function* (input) {
        const session = yield* result.get(input.sessionID)
        const resolved = yield* Effect.gen(function* () {
          const commands = yield* CommandV2.Service
          const cmd: CommandV2.Info = yield* commands.get(input.command).pipe(
            Effect.flatMap((found) =>
              found
                ? Effect.succeed(found)
                : Effect.gen(function* () {
                    const external = yield* ExternalCommandSource.Service
                    const entry = (yield* external.entries()).get(input.command)
                    if (entry)
                      return {
                        name: input.command,
                        template: yield* entry.template,
                        ...(entry.description !== undefined ? { description: entry.description } : {}),
                      } as CommandV2.Info
                    return yield* Effect.die(new Error(`Command not found: ${input.command}`))
                  }),
            ),
          )
          let text = expandCommandTemplate(cmd.template, input.arguments)
          const bashMatches = [...text.matchAll(COMMAND_BASH_REGEX)]
          if (bashMatches.length > 0) {
            const loc = yield* Location.Service
            const appProcess = yield* AppProcess.Service
            const shellPath = Shell.preferred()
            const results = yield* Effect.forEach(bashMatches, (match) =>
              Effect.gen(function* () {
                const command = ChildProcess.make(shellPath, Shell.args(shellPath, match[1], loc.directory), {
                  cwd: loc.directory,
                  extendEnv: true,
                  env: { ...Shell.toolchainEnv(shellPath), TERM: "dumb" },
                  stdin: "ignore",
                  forceKillAfter: Duration.seconds(3),
                })
                const run = yield* appProcess.run(command, {
                  combineOutput: true,
                  maxOutputBytes: SHELL_MAX_OUTPUT_BYTES,
                })
                return run.output?.toString("utf8").trim() ?? ""
              }),
            )
            let index = 0
            text = text.replace(COMMAND_BASH_REGEX, () => results[index++])
          }
          text = text.trim()
          const agents = yield* AgentV2.Service
          const agentName = cmd.agent ?? session.agent
          const agentInfo = agentName ? yield* agents.get(AgentV2.ID.make(agentName)) : undefined
          const isSubtask = (agentInfo?.mode === "subagent" && cmd.subtask !== false) || cmd.subtask === true
          if (isSubtask) {
            const spawner = yield* SessionSpawner.Service
            const spawned = yield* spawner.spawn({
              parentID: input.sessionID,
              text,
              ...(cmd.agent ? { agent: AgentV2.ID.make(cmd.agent) } : {}),
              ...(cmd.model ? { model: cmd.model } : {}),
            })
            return { kind: "subtask" as const, childID: spawned.id }
          }
          return { kind: "prompt" as const, text, agent: cmd.agent, model: cmd.model }
        }).pipe(Effect.provide(locations.get(session.location)), Effect.provide(AppProcess.defaultLayer), Effect.orDie)
        if (resolved.kind === "subtask") return { type: "subtask" as const, childID: resolved.childID }
        if (resolved.agent) {
          yield* guardOneChat(session, resolved.agent, input.sessionID, db)
          yield* events.publish(SessionEvent.AgentSwitched, {
            sessionID: input.sessionID,
            messageID: SessionMessage.ID.create(),
            timestamp: yield* DateTime.now,
            agent: resolved.agent,
          })
        }
        if (resolved.model)
          yield* events.publish(SessionEvent.ModelSwitched, {
            sessionID: input.sessionID,
            messageID: SessionMessage.ID.create(),
            timestamp: yield* DateTime.now,
            model: resolved.model,
          })
        const messageID = input.id ?? SessionMessage.ID.create()
        const prompt = resolvePrompt({ text: resolved.text })
        const delivery = "queue" as const
        const expected = { sessionID: input.sessionID, messageID, prompt, delivery }
        const admitted = yield* SessionInput.admit(db, events, {
          id: messageID,
          sessionID: input.sessionID,
          prompt,
          delivery,
        }).pipe(
          Effect.catchDefect((defect) =>
            defect instanceof SessionInput.LifecycleConflict
              ? new PromptConflictError({ sessionID: input.sessionID, messageID })
              : Effect.die(defect),
          ),
        )
        if (!SessionInput.equivalent(admitted, expected))
          return yield* new PromptConflictError({ sessionID: input.sessionID, messageID })
        yield* execution.wake(admitted.sessionID)
        return { type: "prompt" as const, admitted }
      }),
      switchAgent: Effect.fn("V2Session.switchAgent")(function* (input) {
        const session = yield* result.get(input.sessionID)
        yield* guardOneChat(session, input.agent, input.sessionID, db)
        yield* events.publish(SessionEvent.AgentSwitched, {
          sessionID: input.sessionID,
          messageID: SessionMessage.ID.create(),
          timestamp: yield* DateTime.now,
          agent: input.agent,
        })
      }),
      switchModel: Effect.fn("V2Session.switchModel")(function* (input) {
        const session = yield* result.get(input.sessionID)
        if (input.model === null) {
          if (session.model === undefined) return
          yield* events.publish(SessionEvent.ModelSwitched, {
            sessionID: input.sessionID,
            messageID: SessionMessage.ID.create(),
            timestamp: yield* DateTime.now,
            model: null,
          })
          return
        }
        if (
          session.model?.providerID === input.model.providerID &&
          session.model.id === input.model.id &&
          (session.model.variant ?? "default") === (input.model.variant ?? "default")
        )
          return
        yield* events.publish(SessionEvent.ModelSwitched, {
          sessionID: input.sessionID,
          messageID: SessionMessage.ID.create(),
          timestamp: yield* DateTime.now,
          model: input.model,
        })
      }),
      switchResponder: Effect.fn("V2Session.switchResponder")(function* (input) {
        const session = yield* result.get(input.sessionID)
        if ((session.responder ?? "nova") === input.responder) return
        yield* events.publish(SessionEvent.ResponderSwitched, {
          sessionID: input.sessionID,
          messageID: SessionMessage.ID.create(),
          timestamp: yield* DateTime.now,
          responder: input.responder,
        })
        if (input.responder === "nova") yield* execution.wake(input.sessionID)
      }),
      switchMode: Effect.fn("V2Session.switchMode")(function* (input) {
        const session = yield* result.get(input.sessionID)
        if ((session.permissionMode ?? "ask") === input.permissionMode) return
        yield* events.publish(SessionEvent.ModeSwitched, {
          sessionID: input.sessionID,
          messageID: SessionMessage.ID.create(),
          timestamp: yield* DateTime.now,
          permissionMode: input.permissionMode,
        })
      }),
      switchStrict: Effect.fn("V2Session.switchStrict")(function* (input) {
        yield* result.get(input.sessionID)
        yield* events.publish(SessionEvent.StrictSwitched, {
          sessionID: input.sessionID,
          messageID: SessionMessage.ID.create(),
          timestamp: yield* DateTime.now,
          strict: input.strict,
        })
      }),
      switchFeature: Effect.fn("V2Session.switchFeature")(function* (input) {
        yield* result.get(input.sessionID)
        yield* events.publish(SessionEvent.FeatureSwitched, {
          sessionID: input.sessionID,
          messageID: SessionMessage.ID.create(),
          timestamp: yield* DateTime.now,
          feature: input.feature,
          enabled: input.enabled,
        })
      }),
      switchType: Effect.fn("V2Session.switchType")(function* (input) {
        yield* result.get(input.sessionID)
        yield* events.publish(SessionEvent.TypeSwitched, {
          sessionID: input.sessionID,
          messageID: SessionMessage.ID.create(),
          timestamp: yield* DateTime.now,
          sessionType: input.type,
        })
      }),
      setTitle: Effect.fn("V2Session.setTitle")((input) =>
        patchRecord(input.sessionID, (info) =>
          info.title === input.title
            ? undefined
            : SessionSchema.Info.make({
                ...info,
                title: input.title,
                time: { ...info.time, updated: DateTime.makeUnsafe(Date.now()) },
              }),
        ),
      ),
      setMetadata: Effect.fn("V2Session.setMetadata")((input) =>
        patchRecord(input.sessionID, (info) =>
          SessionSchema.Info.make({
            ...info,
            metadata: input.metadata,
            time: { ...info.time, updated: DateTime.makeUnsafe(Date.now()) },
          }),
        ),
      ),
      setArchived: Effect.fn("V2Session.setArchived")(function* (input) {
        if (input.time !== undefined) {
          yield* Effect.uninterruptible(execution.interrupt(input.sessionID))
          yield* scheduler.evict(input.sessionID)
          yield* stopSessionTreeShells(yield* sessionTreeIDs(db, input.sessionID), "The chat was archived.")
          yield* Effect.uninterruptible(ColleagueStall.clearPending(db, input.sessionID))
        }
        yield* patchRecord(input.sessionID, (info) =>
          SessionSchema.Info.make({
            ...info,
            time: { ...info.time, archived: input.time === undefined ? undefined : DateTime.makeUnsafe(input.time) },
          }),
        )
      }),
      restore: Effect.fn("V2Session.restore")(function* (input) {
        const info = yield* result.get(input.sessionID)
        if (info.time.archived === undefined) return
        const agent = info.agent
        const canonical = agent === undefined ? undefined : SessionSchema.ID.make(`ses_${agent}`)
        if (
          info.parentID !== undefined ||
          agent === undefined ||
          AgentV2.POSTURE_IDS.has(agent) ||
          String(input.agent) !== String(agent) ||
          canonical === undefined ||
          info.id !== canonical
        )
          return yield* new RestoreUnavailableError({
            sessionID: input.sessionID,
            reason: "Only an archived officer's canonical root chat can be restored.",
          })

        const live = yield* liveRootFor(db, String(agent))
        if (live !== undefined && live.id !== info.id)
          return yield* new RestoreUnavailableError({
            sessionID: input.sessionID,
            reason: `Officer ${agent} already has a live chat (${live.id}).`,
          })

        yield* events.publish(
          SessionRecordEvent.Updated,
          {
            sessionID: input.sessionID,
            info: SessionSchema.Info.make({
              ...info,
              ...(info.summary ? { summary: { ...info.summary, diffs: undefined } } : {}),
              time: { ...info.time, archived: undefined },
            }),
            clearArchived: true,
          },
          {
            location: Location.Ref.make({
              directory: info.location.directory,
              workspaceID: info.location.workspaceID,
            }),
          },
        )
      }),
      children: Effect.fn("V2Session.children")(function* (sessionID) {
        yield* result.get(sessionID)
        const rows = yield* db
          .select()
          .from(SessionTable)
          .where(eq(SessionTable.parent_id, sessionID))
          .orderBy(asc(SessionTable.time_created))
          .all()
          .pipe(Effect.orDie)
        return rows.map(fromRow)
      }),
      todos: Effect.fn("V2Session.todos")(function* (sessionID) {
        yield* result.get(sessionID)
        return yield* SessionTodo.readTodos(db, sessionID)
      }),
      fork: Effect.fn("V2Session.fork")(function* (input) {
        const row = yield* db
          .select()
          .from(SessionTable)
          .where(eq(SessionTable.id, input.sessionID))
          .get()
          .pipe(Effect.orDie)
        if (!row) return yield* new NotFoundError({ sessionID: input.sessionID })
        let boundary: number | undefined
        if (input.messageID !== undefined) {
          const anchor = yield* db
            .select({ seq: SessionMessageTable.seq })
            .from(SessionMessageTable)
            .where(
              and(eq(SessionMessageTable.session_id, input.sessionID), eq(SessionMessageTable.id, input.messageID)),
            )
            .get()
            .pipe(Effect.orDie)
          if (!anchor)
            return yield* new SessionRevert.MessageNotFoundError({
              sessionID: input.sessionID,
              messageID: input.messageID,
            })
          boundary = anchor.seq
        }
        const source = fromRow(row)
        const location = Location.Ref.make({
          directory: AbsolutePath.make(row.directory),
          workspaceID: row.workspace_id ?? undefined,
        })
        const inherited = yield* forkSessionConfig(input.sessionID, (id) => store.get(SessionSchema.ID.make(id)))
        const forked = yield* createSessionRecord(
          { db, events, projects, store },
          {
            location,
            parentID: SessionSchema.ID.make(input.sessionID),
            title: SessionTitle.forked(source.title),
            metadata: source.metadata ? structuredClone({ ...source.metadata }) : undefined,
            agent:
              inherited.agent && AgentV2.POSTURE_IDS.has(inherited.agent)
                ? AgentV2.ID.make(inherited.agent)
                : undefined,
            model: inherited.model
              ? ModelV2.Ref.make({
                  id: ModelV2.ID.make(inherited.model.id),
                  providerID: ProviderV2.ID.make(inherited.model.providerID),
                  variant: inherited.model.variant ? ModelV2.VariantID.make(inherited.model.variant) : undefined,
                })
              : undefined,
            device: inherited.device,
            controlBinding: inherited.controlBinding,
            type: inherited.type,
            priority: inherited.priority,
            permissionMode: inherited.permissionMode,
            strict: inherited.strict,
            quality: inherited.quality,
            affective: inherited.affective,
            responder: inherited.responder,
            thinkingBudget: inherited.thinkingBudget,
            surgicalEdits: inherited.surgicalEdits,
            askBeforeChanges: inherited.askBeforeChanges,
            safeMode: inherited.safeMode,
            contextBudget: inherited.contextBudget,
            shortChat: inherited.shortChat,
          },
          // ⚠️ `OwnerRequiredError` is unreachable here and stays out of `fork`'s contract: the call
          // above always passes `parentID`, and that error is raised only for a ROOT. A defect is the
          // honest encoding of "this cannot happen" — if the parentID above ever went away, this
          // would fail loudly at the seam rather than widening an error type nobody can act on.
        ).pipe(Effect.orDie)
        const sourceRows = yield* db
          .select()
          .from(SessionMessageTable)
          .where(
            boundary === undefined
              ? eq(SessionMessageTable.session_id, input.sessionID)
              : and(eq(SessionMessageTable.session_id, input.sessionID), lt(SessionMessageTable.seq, boundary)),
          )
          .orderBy(asc(SessionMessageTable.seq))
          .all()
          .pipe(Effect.orDie)
        for (const messageRow of sourceRows) {
          const message = yield* decode(messageRow)
          const copied = {
            ...message,
            id: SessionMessage.ID.create(),
            ...("sessionID" in message ? { sessionID: forked.id } : {}),
          } as SessionMessage.Message
          yield* events.publish(
            SessionEvent.MessageRecorded,
            { sessionID: forked.id, timestamp: yield* DateTime.now, message: copied },
            { location },
          )
        }
        const sourceCompaction = yield* SessionHistory.latestCompaction(db, SessionSchema.ID.make(input.sessionID))
        if (sourceCompaction && (boundary === undefined || sourceCompaction.prefix_seq < boundary)) {
          const prefixCount = sourceRows.filter((messageRow) => messageRow.seq <= sourceCompaction.prefix_seq).length
          const forkedRows = yield* db
            .select({ seq: SessionMessageTable.seq })
            .from(SessionMessageTable)
            .where(eq(SessionMessageTable.session_id, forked.id))
            .orderBy(asc(SessionMessageTable.seq))
            .all()
            .pipe(Effect.orDie)
          const forkedPrefixSeq =
            prefixCount > 0 && forkedRows.length === sourceRows.length ? forkedRows[prefixCount - 1]?.seq : undefined
          if (forkedPrefixSeq !== undefined)
            yield* events.publish(SessionEvent.Compaction.Ended, {
              sessionID: forked.id,
              messageID: SessionMessage.ID.create(),
              timestamp: yield* DateTime.now,
              reason: sourceCompaction.reason,
              text: sourceCompaction.summary,
              recent: sourceCompaction.recent,
              prefixSeq: forkedPrefixSeq,
              prefixHash: yield* SessionHistory.prefixHash(db, forked.id, forkedPrefixSeq),
            })
        }
        const fresh = yield* store.get(forked.id)
        return fresh ?? forked
      }),
      remove: Effect.fn("V2Session.remove")(removeRecord),
      compact: Effect.fn("V2Session.compact")(function* (input) {
        yield* result.get(input.sessionID)
        const attempt = yield* attempts.get(input.sessionID).pipe(Effect.orElseSucceed(() => undefined))
        const wasRunning =
          (yield* execution.active).has(input.sessionID) ||
          (attempt !== undefined && ["starting", "busy", "recovering"].includes(attempt.state))
        yield* compactionRequests.request(input.sessionID)
        yield* Effect.uninterruptible(execution.interrupt(input.sessionID))
        yield* (wasRunning ? execution.resume(input.sessionID) : execution.wake(input.sessionID)).pipe(
          Effect.catchCause((cause) =>
            Log.event("session.compaction.resume.failed", {
              "session.id": String(input.sessionID),
              "session.cause": Log.fault(cause),
            }),
          ),
        )
      }),
      wait: Effect.fn("V2Session.wait")(function* (sessionID) {
        const existing = yield* result.get(sessionID)
        if (existing.result !== undefined) return
        const joined = yield* SessionJoin.fromParts({
          events,
          session: (childID) => store.get(childID),
          sequence: (childID) => EventV2.latestSequence(db, childID),
          attempt: (childID) => attempts.get(childID),
        }).awaitCompletion({
          childID: sessionID,
          timeoutMs: SessionJoin.JOIN_TIMEOUT_MS,
        })
        if (!joined.completed) return yield* new OperationUnavailableError({ operation: "wait" })
      }),
      active: execution.active,
      resume: Effect.fn("V2Session.resume")(function* (sessionID) {
        yield* result.get(sessionID)
        yield* execution.resume(sessionID)
      }),
      interrupt: Effect.fn("V2Session.interrupt")((sessionID) =>
        Effect.uninterruptible(execution.interrupt(sessionID)),
      ),
      revert: {
        stage: Effect.fn("V2Session.revert.stage")(function* (input) {
          const session = yield* result.get(input.sessionID)
          return yield* SessionRevert.stage({ session, messageID: input.messageID, files: input.files }).pipe(
            Effect.provideService(Database.Service, database),
            Effect.provideService(EventV2.Service, events),
            Effect.provide(locations.get(session.location)),
          )
        }),
        clear: Effect.fn("V2Session.revert.clear")(function* (sessionID) {
          const session = yield* result.get(sessionID)
          yield* SessionRevert.clear(session).pipe(
            Effect.provideService(EventV2.Service, events),
            Effect.provide(locations.get(session.location)),
          )
        }),
        commit: Effect.fn("V2Session.revert.commit")(function* (sessionID) {
          const session = yield* result.get(sessionID)
          yield* SessionRevert.commit(session).pipe(Effect.provideService(EventV2.Service, events))
        }),
      },
    })

    return result
  }),
)

export const defaultLayer = layer.pipe(
  Layer.provide(SessionRunCoordinator.wakeLayer),
  Layer.provide(BashJobs.killRelayServiceLayer),
  Layer.provide(SessionStore.defaultLayer),
  Layer.provide(SessionExecutionAttempt.defaultLayer),
  Layer.provide(SessionProjector.defaultLayer),
  Layer.provide(EventV2.defaultLayer),
  Layer.provide(AgentConfigStore.defaultLayer),
  Layer.provide(Database.defaultLayer),
  Layer.provide(ProjectV2.defaultLayer),
  Layer.provide(SessionCompactionRequest.defaultLayer),
  Layer.orDie,
)

const resolvePrompt = (input: PromptInput.Prompt) =>
  Prompt.make({
    text: input.text,
    agents: input.agents,
    ...(input.origin === undefined ? {} : { origin: input.origin }),
    files: input.files?.map((file) => {
      const dataMime = file.uri.match(/^data:([^;,]+)[;,]/i)?.[1]
      const target = URL.canParse(file.uri) ? new URL(file.uri).pathname : (file.name ?? file.uri)
      return {
        ...file,
        mime: dataMime ?? (target.endsWith("/") ? "application/x-directory" : FSUtil.mimeType(target)),
      }
    }),
  })

export const node = makeGlobalNode({
  service: Service,
  layer: layer.pipe(Layer.orDie),
  deps: [
    Database.node,
    EventV2.node,
    ProjectV2.node,
    SessionExecution.node,
    SessionExecutionAttempt.node,
    SessionRunCoordinator.wakeNode,
    SessionScheduler.node,
    SessionStore.node,
    BashJobs.killRelayNode,
    LocationServiceMap.node,
    SessionProjector.node,
    SessionCompactionRequest.node,
    AgentConfigStore.node,
    SettingsConfigStore.node,
  ],
})