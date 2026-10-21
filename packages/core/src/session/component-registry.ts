export * as SessionComponentRegistry from "./component-registry"

import { SessionFeature } from "@novaclaw/schema/session-feature"
import { and, asc, eq } from "drizzle-orm"
import { Context, DateTime, Effect, Layer, Schema } from "effect"
import { Database } from "../database/database"
import { makeGlobalNode } from "../effect/app-node"
import { CatalogStore } from "../catalog-store"
import { EventV2 } from "../event"
import { Model } from "@novaclaw/schema/model"
import { ProjectV2 } from "../project"
import { SessionStrict } from "@novaclaw/schema/session-strict"
import { SessionType } from "@novaclaw/schema/session-type"
import { AbsolutePath, NonNegativeInt, PositiveInt, RelativePath } from "../schema"
import path from "node:path"
import { Durable } from "./durable"
import { SessionEvent } from "./event"
import { SessionMessage } from "./message"
import { SessionSchema } from "./schema"
import { SessionComponentTable, SessionTable } from "./sql"
import { SessionLocationRecovery } from "./location-recovery"

export const LIFETIMES = ["entity", "attempt", "bounded"] as const
export type Lifetime = (typeof LIFETIMES)[number]
export const CARDINALITIES = ["singleton", "set"] as const
export type Cardinality = (typeof CARDINALITIES)[number]

export const KERNEL_KIND_NAMES = [
  "title",
  "tuning",
  "permission_mode",
  "working_folder",
  "missing_working_folder",
  "device",
  "priority",
  "model",
  "agent",
  "session_type",
  "responder",
  "strict",
  "goal",
  "durable",
  "durable_prompt",
  "coordination_prompt",
  "todo_prompt",
  "plan",
  "control_binding",
  "observation",
] as const
export type KernelKind = (typeof KERNEL_KIND_NAMES)[number]

const TOOL_KIND_PATTERN = /^tool\/[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/
export const ToolKind = Schema.String.check(Schema.isPattern(TOOL_KIND_PATTERN)).pipe(
  Schema.brand("SessionComponent.ToolKind"),
)
export type ToolKind = typeof ToolKind.Type

export const ComponentID = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9._:-]{0,127}$/)).pipe(
  Schema.brand("SessionComponent.ID"),
)
export type ComponentID = typeof ComponentID.Type

export interface AttemptFence {
  readonly attemptID: string
  readonly generation: number
}

export const Observation = Schema.Struct({
  handle: Schema.NonEmptyString,
  capturedAt: NonNegativeInt,
  digest: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  region: Schema.NullOr(
    Schema.Struct({
      x: NonNegativeInt,
      y: NonNegativeInt,
      width: PositiveInt,
      height: PositiveInt,
    }),
  ),
}).annotate({ identifier: "SessionComponent.Observation" })
export type Observation = typeof Observation.Type

export const Goal = Schema.Struct({
  text: Schema.NonEmptyString,
}).annotate({ identifier: "SessionComponent.Goal" })
export type Goal = typeof Goal.Type

export const DURABLE_ITEMS_MAX = Durable.DURABLE_ITEMS_MAX
export const DURABLE_NAME_MAX = Durable.DURABLE_NAME_MAX
export const DURABLE_VALUE_MAX = Durable.DURABLE_VALUE_MAX

export const DurableItem = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(DURABLE_NAME_MAX), Schema.isPattern(/^[^\r\n]+$/u)),
  value: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(DURABLE_VALUE_MAX),
    Schema.isPattern(/^[^\r\n]+$/u),
  ),
}).annotate({ identifier: "SessionComponent.DurableItem" })
export type DurableItem = typeof DurableItem.Type

export const DurablePrompt = Schema.Struct({
  text: Schema.String,
}).annotate({ identifier: "SessionComponent.DurablePrompt" })
export type DurablePrompt = typeof DurablePrompt.Type

export const CoordinationPrompt = Schema.Struct({
  tasks: Schema.Record(Schema.String, Schema.String),
}).annotate({ identifier: "SessionComponent.CoordinationPrompt" })
export type CoordinationPrompt = typeof CoordinationPrompt.Type

export const TodoPrompt = Schema.Struct({
  text: Schema.String,
}).annotate({ identifier: "SessionComponent.TodoPrompt" })
export type TodoPrompt = typeof TodoPrompt.Type

export const PlanVerdict = Schema.Struct({
  check: Schema.NonEmptyString,
  passedAt: NonNegativeInt,
  evidence: Schema.NonEmptyString,
}).annotate({ identifier: "SessionComponent.PlanVerdict" })
export type PlanVerdict = typeof PlanVerdict.Type

export const PlanStep = Schema.Struct({
  position: NonNegativeInt,
  text: Schema.NonEmptyString,
  status: Schema.NonEmptyString,
  priority: Schema.optional(Schema.NonEmptyString),
  verdict: Schema.NullOr(PlanVerdict),
}).annotate({ identifier: "SessionComponent.PlanStep" })
export type PlanStep = typeof PlanStep.Type

export const planComponentID = (position: number) => `step-${String(position).padStart(8, "0")}`

export interface Projection<A> {
  readonly validate?: (sessionID: SessionSchema.ID, value: A) => Effect.Effect<void, unknown>
  readonly get: (sessionID: SessionSchema.ID) => Effect.Effect<A | undefined, unknown>
  readonly put: (sessionID: SessionSchema.ID, value: A) => Effect.Effect<void, unknown>
  readonly remove?: (sessionID: SessionSchema.ID) => Effect.Effect<boolean, unknown>
}

export interface Definition<A = any> {
  readonly kind: KernelKind | ToolKind
  readonly owner: "kernel" | `tool/${string}`
  readonly description: string
  readonly cardinality: Cardinality
  readonly lifetime: Lifetime
  readonly version: number
  readonly codec: Schema.Codec<A, Schema.Json>
  readonly removable?: boolean
  readonly projection?: Projection<A>
  readonly validateWrite?: (input: {
    readonly id?: string
    readonly value: A
    readonly system: boolean
  }) => Effect.Effect<void, unknown>
  readonly validateRemove?: (input: { readonly id?: string; readonly system: boolean }) => Effect.Effect<void, unknown>
  readonly migrate?: (input: { readonly version: number; readonly value: Schema.Json }) => Effect.Effect<A>
}
type AnyDefinition = Definition

export interface DefinitionInfo {
  readonly kind: string
  readonly owner: string
  readonly description: string
  readonly cardinality: Cardinality
  readonly lifetime: Lifetime
  readonly version: number
  readonly removable: boolean
  readonly schema: unknown
}

export interface Entry {
  readonly sessionID: SessionSchema.ID
  readonly kind: string
  readonly id?: ComponentID
  readonly value: Schema.Json
  readonly version: number
  readonly lifetime: Lifetime
  readonly attempt?: AttemptFence
  readonly expiresAt?: number
  readonly stale: boolean
  readonly staleReason?: "attempt-missing" | "attempt-mismatch" | "expired"
}

export class RegistryError extends Schema.TaggedErrorClass<RegistryError>()("SessionComponent.RegistryError", {
  message: Schema.String,
}) {}

export class UnknownKindError extends Schema.TaggedErrorClass<UnknownKindError>()("SessionComponent.UnknownKind", {
  kind: Schema.String,
}) {
  override get message() {
    return `Unknown session component kind: ${this.kind}`
  }
}

export class InvalidValueError extends Schema.TaggedErrorClass<InvalidValueError>()("SessionComponent.InvalidValue", {
  kind: Schema.String,
  message: Schema.String,
}) {}

export class StoredValueError extends Schema.TaggedErrorClass<StoredValueError>()("SessionComponent.StoredValueError", {
  kind: Schema.String,
  id: Schema.optional(Schema.String),
  version: Schema.Int,
  message: Schema.String,
}) {}

type ComponentError = RegistryError | UnknownKindError | InvalidValueError | StoredValueError

export interface PutInput {
  readonly sessionID: SessionSchema.ID
  readonly kind: string
  readonly id?: string
  readonly value: unknown
  readonly attempt?: AttemptFence
  readonly expiresAt?: number
  readonly system?: true
}

export interface ReplaceSetInput {
  readonly sessionID: SessionSchema.ID
  readonly kind: string
  readonly items: ReadonlyArray<{ readonly id: string; readonly value: unknown }>
  readonly system?: true
}

export interface ReadInput {
  readonly sessionID: SessionSchema.ID
  readonly kind: string
  readonly id?: string
  readonly attempt?: AttemptFence
  readonly now?: number
}

export interface Interface {
  readonly registerTool: <A>(definition: Definition<A>) => Effect.Effect<void, RegistryError>
  readonly definitions: () => ReadonlyArray<DefinitionInfo>
  readonly validate: (input: {
    sessionID: SessionSchema.ID
    kind: string
    id?: string
    value: unknown
  }) => Effect.Effect<Schema.Json, ComponentError>
  readonly validateRemoval: (input: {
    readonly sessionID: SessionSchema.ID
    readonly kind: string
    readonly id?: string
  }) => Effect.Effect<void, ComponentError>
  readonly get: (input: ReadInput) => Effect.Effect<Entry | undefined, ComponentError>
  readonly list: (input: Omit<ReadInput, "id">) => Effect.Effect<ReadonlyArray<Entry>, ComponentError>
  readonly put: (input: PutInput) => Effect.Effect<Entry, ComponentError>
  readonly replaceSet: (input: ReplaceSetInput) => Effect.Effect<void, ComponentError>
  readonly remove: (
    input: Omit<ReadInput, "attempt" | "now"> & { readonly system?: boolean },
  ) => Effect.Effect<boolean, ComponentError>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/SessionComponentRegistry") {}

const SINGLETON_ID = ""
const kernelNames = new Set<string>(KERNEL_KIND_NAMES)

export const toolKind = (owner: string, name: string): ToolKind =>
  Schema.decodeUnknownSync(ToolKind)(`tool/${owner}/${name}`)

export const kernelDefinition = <A>(input: Omit<Definition<A>, "owner"> & { readonly kind: KernelKind }) =>
  ({ ...input, owner: "kernel" }) satisfies Definition<A>

const tuningFields = Object.fromEntries(
  SessionFeature.Name.literals.map((name) => [name, Schema.optional(Schema.Boolean)]),
) as { readonly [Name in SessionFeature.Name]: Schema.optional<Schema.Boolean> }

export const Tuning = Schema.Struct(tuningFields).annotate({ identifier: "SessionComponent.Tuning" })
export type Tuning = typeof Tuning.Type

export const ObservationDefinition = kernelDefinition({
  kind: "observation",
  description:
    "The latest screen frame sampled during this execution attempt: its local handle, capture time, SHA-256 digest, and exact covered region. A null region means the whole bound display.",
  cardinality: "singleton",
  lifetime: "attempt",
  version: 1,
  codec: Observation,
})

export const GoalDefinition = kernelDefinition({
  kind: "goal",
  description:
    "The session's durable objective. It survives transcript compaction and steers goal-oriented work. READ-ONLY to an agent: the goal is set by the user or by a superior officer, never by the colleague that must deliver it.",
  cardinality: "singleton",
  lifetime: "entity",
  version: 1,
  codec: Goal,
  validateWrite: ({ system }) =>
    system
      ? Effect.void
      : Effect.fail(
          new Error(
            "A session's durable goal is set by the user or by a superior officer, not by the agent that must deliver it: an agent that can rewrite its own objective can walk away from the one it was given.",
          ),
        ),
  validateRemove: ({ system }) =>
    system
      ? Effect.void
      : Effect.fail(
          new Error("A session's durable goal is cleared by the user or by a superior officer, not by the agent."),
        ),
})

export const DurableItemDefinition = kernelDefinition({
  kind: "durable",
  description:
    "One named item of the session's memo area: a short name and a short value the colleague must not lose to a compaction. The AGENT writes these (`memo_set` / `memo_clear`) and the harness reads them to rebuild the area after a rewrite — unlike `goal`, which the colleague may never author, this one is its own working memory.",
  cardinality: "set",
  lifetime: "entity",
  version: 1,
  codec: DurableItem,
  validateWrite: ({ id, value }) =>
    id === Durable.keyOf(value.name)
      ? Effect.void
      : Effect.fail(new Error(`Durable item id must be ${Durable.keyOf(value.name)} for the name it carries`)),
})

export const DurablePromptDefinition = kernelDefinition({
  kind: "durable_prompt",
  description:
    "The durable area as rendered into the system prompt: the materialised `Name: Value` lines of every `durable` item, written by the KERNEL after a context rewrite. READ-ONLY to an agent by construction — a hand-written area would silently disagree with the shadow copy it claims to be a view of.",
  cardinality: "singleton",
  lifetime: "entity",
  version: 1,
  codec: DurablePrompt,
  validateWrite: ({ system }) =>
    system
      ? Effect.void
      : Effect.fail(
          new Error(
            "The memo area is materialised by the kernel after a context rewrite, from the `durable` items. Use `memo_set` and `memo_clear`: writing this would leave the area and the shadow copy it is a view of disagreeing.",
          ),
        ),
  validateRemove: ({ system }) =>
    system
      ? Effect.void
      : Effect.fail(new Error("The durable area is cleared by the kernel when its last item is cleared.")),
})

export const CoordinationPromptDefinition = kernelDefinition({
  kind: "coordination_prompt",
  description:
    "The coordination tasks as rendered into the system prompt: the officer's own task and its direct reports', materialised by the KERNEL after a context rewrite. READ-ONLY to an agent by construction — a live read would edit the prompt mid-epoch.",
  cardinality: "singleton",
  lifetime: "entity",
  version: 1,
  codec: CoordinationPrompt,
  validateWrite: ({ system }) =>
    system
      ? Effect.void
      : Effect.fail(
          new Error(
            "The coordination board is materialised by the kernel after a context rewrite, from the `agent_coordination` rows. Use the `coordination` tool: writing this would leave the prompt and the tasks it claims to show disagreeing.",
          ),
        ),
  validateRemove: ({ system }) =>
    system
      ? Effect.void
      : Effect.fail(new Error("The coordination board is cleared by the kernel when it is rewritten.")),
})

export const TodoPromptDefinition = kernelDefinition({
  kind: "todo_prompt",
  description:
    "The checklist as rendered into the system prompt, materialised by the KERNEL after a context rewrite. READ-ONLY to an agent by construction: the agent writes the live list with `todowrite`, and a live re-render would edit the prompt mid-epoch, invalidating the cached prefix.",
  cardinality: "singleton",
  lifetime: "entity",
  version: 1,
  codec: TodoPrompt,
  validateWrite: ({ system }) =>
    system
      ? Effect.void
      : Effect.fail(
          new Error(
            "The checklist board is materialised by the kernel after a context rewrite, from the `plan` components. Use the `todowrite` tool: writing this would leave the prompt and the checklist it claims to show disagreeing.",
          ),
        ),
  validateRemove: ({ system }) =>
    system
      ? Effect.void
      : Effect.fail(new Error("The checklist board is cleared by the kernel when it is rewritten.")),
})

export const PlanDefinition = kernelDefinition({
  kind: "plan",
  description:
    "One ordered step in the session's shallow execution plan. A non-null verdict is written only by the kernel after running its named check.",
  cardinality: "set",
  lifetime: "entity",
  version: 1,
  codec: PlanStep,
  validateWrite: ({ id, value, system }) => {
    if (id !== planComponentID(value.position))
      return Effect.fail(new Error(`Plan step ${value.position} must use id ${planComponentID(value.position)}`))
    return value.verdict === null || system
      ? Effect.void
      : Effect.fail(new Error("Plan verdicts are kernel-owned; run the check instead of declaring it passed"))
  },
})

export const toolDefinition = <A>(
  owner: string,
  input: Omit<Definition<A>, "kind" | "owner"> & { readonly name: string },
) => {
  const { name, ...definition } = input
  return { ...definition, kind: toolKind(owner, name), owner: `tool/${owner}` } satisfies Definition<A>
}

const infoOf = (definition: AnyDefinition): DefinitionInfo => ({
  kind: definition.kind,
  owner: definition.owner,
  description: definition.description,
  cardinality: definition.cardinality,
  lifetime: definition.lifetime,
  version: definition.version,
  removable: definition.removable !== false,
  schema: Schema.toJsonSchemaDocument(definition.codec),
})

const storedID = (definition: AnyDefinition, id: string | undefined): Effect.Effect<string, RegistryError> => {
  if (definition.cardinality === "singleton") {
    return id === undefined
      ? Effect.succeed(SINGLETON_ID)
      : Effect.fail(new RegistryError({ message: `${definition.kind} is a singleton and does not take an id` }))
  }
  if (id === undefined)
    return Effect.fail(new RegistryError({ message: `${definition.kind} is a set and requires an id` }))
  return Schema.decodeUnknownEffect(ComponentID)(id).pipe(
    Effect.map(String),
    Effect.mapError(() => new RegistryError({ message: `Invalid component id for ${definition.kind}: ${id}` })),
  )
}

const assertLifetime = (definition: AnyDefinition, input: PutInput): Effect.Effect<void, RegistryError> => {
  if (definition.lifetime === "entity") {
    return input.attempt === undefined && input.expiresAt === undefined
      ? Effect.void
      : Effect.fail(new RegistryError({ message: `${definition.kind} has entity lifetime; attempt/expiry is invalid` }))
  }
  if (definition.lifetime === "attempt") {
    return input.attempt !== undefined &&
      input.attempt.attemptID.length > 0 &&
      Number.isInteger(input.attempt.generation) &&
      input.attempt.generation >= 0 &&
      input.expiresAt === undefined
      ? Effect.void
      : Effect.fail(
          new RegistryError({
            message: `${definition.kind} requires a non-empty attempt id, generation, and no expiry`,
          }),
        )
  }
  return input.expiresAt !== undefined && Number.isSafeInteger(input.expiresAt) && input.attempt === undefined
    ? Effect.void
    : Effect.fail(
        new RegistryError({ message: `${definition.kind} requires an integer expiresAt and no attempt fence` }),
      )
}

const definitionProblem = (definition: AnyDefinition, expectedOwner: "kernel" | "tool"): string | undefined => {
  if (expectedOwner === "kernel") {
    if (definition.owner !== "kernel" || !kernelNames.has(definition.kind))
      return `Invalid compiled session component definition: ${definition.kind} (${definition.owner})`
  } else {
    if (
      !TOOL_KIND_PATTERN.test(String(definition.kind)) ||
      definition.owner !== `tool/${String(definition.kind).split("/")[1]}`
    )
      return `Dynamic component kinds must own a tool/<owner>/<kind> namespace`
    if (kernelNames.has(definition.kind)) return `Kernel component kind cannot be registered: ${definition.kind}`
  }
  if (!(CARDINALITIES as ReadonlyArray<string>).includes(definition.cardinality))
    return `Invalid cardinality for ${definition.kind}`
  if (!(LIFETIMES as ReadonlyArray<string>).includes(definition.lifetime))
    return `Invalid lifetime for ${definition.kind}`
  if (!Number.isInteger(definition.version) || definition.version < 1)
    return `Component schema version must be a positive integer`
  if (definition.description.trim().length === 0) return `Component description must not be empty`
  if (definition.projection && (definition.cardinality !== "singleton" || definition.lifetime !== "entity"))
    return `Projected component ${definition.kind} must be an entity-lifetime singleton`
  try {
    Schema.toJsonSchemaDocument(definition.codec)
  } catch (cause) {
    return `Component schema cannot be rendered for introspection: ${String(cause)}`
  }
  return undefined
}

export const make = (kernelDefinitions: ReadonlyArray<AnyDefinition> = []) =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const definitions = new Map<string, AnyDefinition>()

    for (const definition of kernelDefinitions) {
      const problem = definitionProblem(definition, "kernel")
      if (problem) return yield* Effect.die(new Error(problem))
      if (definitions.has(definition.kind))
        return yield* Effect.die(new Error(`Duplicate compiled session component kind: ${definition.kind}`))
      definitions.set(definition.kind, definition)
    }

    const definitionOf = (kind: string): Effect.Effect<AnyDefinition, UnknownKindError> => {
      const definition = definitions.get(kind)
      return definition ? Effect.succeed(definition) : Effect.fail(new UnknownKindError({ kind }))
    }

    const projectionFailure = (definition: AnyDefinition, operation: string, cause: unknown) =>
      new RegistryError({
        message: `${operation} ${definition.kind} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      })

    const decodeInput = (definition: AnyDefinition, value: unknown) =>
      Schema.decodeUnknownEffect(definition.codec)(value).pipe(
        Effect.mapError((cause) => new InvalidValueError({ kind: definition.kind, message: String(cause) })),
      )

    const decodeWrite = (definition: AnyDefinition, value: unknown) =>
      Schema.decodeUnknownEffect(definition.codec, { errors: "all", onExcessProperty: "error" })(value).pipe(
        Effect.mapError((cause) => new InvalidValueError({ kind: definition.kind, message: String(cause) })),
      )

    const encodeInput = (definition: AnyDefinition, value: unknown) =>
      Schema.encodeEffect(definition.codec)(value).pipe(
        Effect.mapError((cause) => new InvalidValueError({ kind: definition.kind, message: String(cause) })),
      )

    const validate = Effect.fn("SessionComponent.validate")(function* (input: {
      sessionID: SessionSchema.ID
      kind: string
      id?: string
      value: unknown
    }) {
      const definition = yield* definitionOf(input.kind)
      const decoded = yield* decodeWrite(definition, input.value)
      if (definition.validateWrite)
        yield* definition
          .validateWrite({ id: input.id, value: decoded, system: false })
          .pipe(Effect.mapError((cause) => projectionFailure(definition, "Validating", cause)))
      if (definition.projection?.validate)
        yield* definition.projection
          .validate(input.sessionID, decoded)
          .pipe(Effect.mapError((cause) => projectionFailure(definition, "Validating", cause)))
      return yield* encodeInput(definition, decoded)
    })

    const validateRemoval = Effect.fn("SessionComponent.validateRemoval")(function* (input: {
      readonly sessionID: SessionSchema.ID
      readonly kind: string
      readonly id?: string
    }) {
      const definition = yield* definitionOf(input.kind)
      yield* storedID(definition, input.id)
      if (definition.removable === false)
        return yield* new RegistryError({ message: `${definition.kind} cannot be removed` })
      if (definition.validateRemove)
        yield* definition
          .validateRemove({ ...(input.id === undefined ? {} : { id: input.id }), system: false })
          .pipe(Effect.mapError((cause) => projectionFailure(definition, "Validating removal of", cause)))
    })

    const projectedEntry = Effect.fn("SessionComponent.projectedEntry")(function* (
      definition: AnyDefinition,
      sessionID: SessionSchema.ID,
      value: unknown,
    ) {
      const decoded = yield* decodeInput(definition, value)
      return {
        sessionID,
        kind: definition.kind,
        value: yield* encodeInput(definition, decoded),
        version: definition.version,
        lifetime: definition.lifetime,
        stale: false,
      } satisfies Entry
    })

    const decodeStored = Effect.fn("SessionComponent.decodeStored")(function* (
      definition: AnyDefinition,
      row: typeof SessionComponentTable.$inferSelect,
    ) {
      const decodeCurrent = (value: unknown) =>
        Schema.decodeUnknownEffect(definition.codec)(value).pipe(
          Effect.mapError(
            (cause) =>
              new StoredValueError({
                kind: row.kind,
                ...(row.component_id === SINGLETON_ID ? {} : { id: row.component_id }),
                version: row.schema_version,
                message: String(cause),
              }),
          ),
        )
      const decoded =
        row.schema_version === definition.version
          ? yield* decodeCurrent(row.value)
          : definition.migrate
            ? yield* definition.migrate({ version: row.schema_version, value: row.value }).pipe(
                Effect.mapError(
                  (cause) =>
                    new StoredValueError({
                      kind: row.kind,
                      ...(row.component_id === SINGLETON_ID ? {} : { id: row.component_id }),
                      version: row.schema_version,
                      message: String(cause),
                    }),
                ),
              )
            : yield* new StoredValueError({
                kind: row.kind,
                ...(row.component_id === SINGLETON_ID ? {} : { id: row.component_id }),
                version: row.schema_version,
                message: `No migration from schema version ${row.schema_version} to ${definition.version}`,
              })
      return yield* Schema.encodeEffect(definition.codec)(decoded).pipe(
        Effect.mapError(
          (cause) =>
            new StoredValueError({
              kind: row.kind,
              ...(row.component_id === SINGLETON_ID ? {} : { id: row.component_id }),
              version: row.schema_version,
              message: String(cause),
            }),
        ),
      )
    })

    const entryOf = Effect.fn("SessionComponent.entryOf")(function* (
      definition: AnyDefinition,
      row: typeof SessionComponentTable.$inferSelect,
      attempt: AttemptFence | undefined,
      now: number,
    ) {
      const value = yield* decodeStored(definition, row)
      const staleReason =
        row.lifetime === "attempt"
          ? attempt === undefined
            ? "attempt-missing"
            : row.attempt_id !== attempt.attemptID || row.generation !== attempt.generation
              ? "attempt-mismatch"
              : undefined
          : row.lifetime === "bounded" && row.expires_at !== null && row.expires_at <= now
            ? "expired"
            : undefined
      return {
        sessionID: row.session_id,
        kind: row.kind,
        ...(row.component_id === SINGLETON_ID ? {} : { id: ComponentID.make(row.component_id) }),
        value,
        version: row.schema_version,
        lifetime: row.lifetime,
        ...(row.attempt_id === null || row.generation === null
          ? {}
          : { attempt: { attemptID: row.attempt_id, generation: row.generation } }),
        ...(row.expires_at === null ? {} : { expiresAt: row.expires_at }),
        stale: staleReason !== undefined,
        ...(staleReason === undefined ? {} : { staleReason }),
      } satisfies Entry
    })

    const get = Effect.fn("SessionComponent.get")(function* (input: ReadInput) {
      const definition = yield* definitionOf(input.kind)
      const componentID = yield* storedID(definition, input.id)
      if (definition.projection) {
        const value = yield* definition.projection
          .get(input.sessionID)
          .pipe(Effect.mapError((cause) => projectionFailure(definition, "Reading", cause)))
        return value === undefined ? undefined : yield* projectedEntry(definition, input.sessionID, value)
      }
      const row = yield* db
        .select()
        .from(SessionComponentTable)
        .where(
          and(
            eq(SessionComponentTable.session_id, input.sessionID),
            eq(SessionComponentTable.kind, definition.kind),
            eq(SessionComponentTable.component_id, componentID),
          ),
        )
        .get()
        .pipe(Effect.orDie)
      return row ? yield* entryOf(definition, row, input.attempt, input.now ?? Date.now()) : undefined
    })

    const list = Effect.fn("SessionComponent.list")(function* (input: Omit<ReadInput, "id">) {
      const definition = yield* definitionOf(input.kind)
      if (definition.projection) {
        const entry = yield* get(input)
        return entry === undefined ? [] : [entry]
      }
      const rows = yield* db
        .select()
        .from(SessionComponentTable)
        .where(
          and(eq(SessionComponentTable.session_id, input.sessionID), eq(SessionComponentTable.kind, definition.kind)),
        )
        .orderBy(asc(SessionComponentTable.component_id))
        .all()
        .pipe(Effect.orDie)
      return yield* Effect.forEach(rows, (row) => entryOf(definition, row, input.attempt, input.now ?? Date.now()))
    })

    const put = Effect.fn("SessionComponent.put")(function* (input: PutInput) {
      const definition = yield* definitionOf(input.kind)
      const componentID = yield* storedID(definition, input.id)
      yield* assertLifetime(definition, input)
      const decoded = yield* decodeWrite(definition, input.value)
      if (definition.validateWrite)
        yield* definition
          .validateWrite({ id: input.id, value: decoded, system: input.system === true })
          .pipe(Effect.mapError((cause) => projectionFailure(definition, "Writing", cause)))
      if (definition.projection?.validate)
        yield* definition.projection
          .validate(input.sessionID, decoded)
          .pipe(Effect.mapError((cause) => projectionFailure(definition, "Writing", cause)))
      const value = yield* encodeInput(definition, decoded)
      if (definition.projection) {
        yield* definition.projection
          .put(input.sessionID, decoded)
          .pipe(Effect.mapError((cause) => projectionFailure(definition, "Writing", cause)))
        return yield* projectedEntry(definition, input.sessionID, decoded)
      }
      const now = Date.now()
      yield* db
        .insert(SessionComponentTable)
        .values({
          session_id: input.sessionID,
          kind: definition.kind,
          component_id: componentID,
          schema_version: definition.version,
          lifetime: definition.lifetime,
          attempt_id: input.attempt?.attemptID,
          generation: input.attempt?.generation,
          expires_at: input.expiresAt,
          value,
          time_created: now,
          time_updated: now,
        })
        .onConflictDoUpdate({
          target: [SessionComponentTable.session_id, SessionComponentTable.kind, SessionComponentTable.component_id],
          set: {
            schema_version: definition.version,
            lifetime: definition.lifetime,
            attempt_id: input.attempt?.attemptID ?? null,
            generation: input.attempt?.generation ?? null,
            expires_at: input.expiresAt ?? null,
            value,
            time_updated: now,
          },
        })
        .run()
        .pipe(Effect.orDie)
      return (yield* get({
        sessionID: input.sessionID,
        kind: definition.kind,
        ...(input.id === undefined ? {} : { id: input.id }),
        ...(input.attempt === undefined ? {} : { attempt: input.attempt }),
        now,
      }))!
    })

    const replaceSet = Effect.fn("SessionComponent.replaceSet")(function* (input: ReplaceSetInput) {
      const definition = yield* definitionOf(input.kind)
      if (definition.cardinality !== "set")
        return yield* new RegistryError({ message: `${definition.kind} is not a set; use put` })
      if (definition.projection)
        return yield* new RegistryError({ message: `${definition.kind} is projected; it has no set to replace` })
      const rows: Array<{ componentID: string; value: Schema.Json }> = []
      for (const item of input.items) {
        const componentID = yield* storedID(definition, item.id)
        const put: PutInput = { sessionID: input.sessionID, kind: input.kind, id: item.id, value: item.value }
        yield* assertLifetime(definition, put)
        const decoded = yield* decodeWrite(definition, item.value)
        if (definition.validateWrite)
          yield* definition
            .validateWrite({ id: item.id, value: decoded, system: input.system === true })
            .pipe(Effect.mapError((cause) => projectionFailure(definition, "Writing", cause)))
        rows.push({ componentID, value: yield* encodeInput(definition, decoded) })
      }
      const now = Date.now()
      yield* db
        .transaction((tx) =>
          Effect.gen(function* () {
            yield* tx
              .delete(SessionComponentTable)
              .where(
                and(
                  eq(SessionComponentTable.session_id, input.sessionID),
                  eq(SessionComponentTable.kind, definition.kind),
                ),
              )
              .run()
            if (rows.length === 0) return
            yield* tx
              .insert(SessionComponentTable)
              .values(
                rows.map((row) => ({
                  session_id: input.sessionID,
                  kind: definition.kind,
                  component_id: row.componentID,
                  schema_version: definition.version,
                  lifetime: definition.lifetime,
                  value: row.value,
                  time_created: now,
                  time_updated: now,
                })),
              )
              .run()
          }),
        )
        .pipe(Effect.orDie)
    })

    const remove = Effect.fn("SessionComponent.remove")(function* (
      input: Omit<ReadInput, "attempt" | "now"> & { readonly system?: boolean },
    ) {
      const definition = yield* definitionOf(input.kind)
      const componentID = yield* storedID(definition, input.id)
      if (definition.removable === false)
        return yield* new RegistryError({ message: `${definition.kind} cannot be removed` })
      if (definition.validateRemove)
        yield* definition
          .validateRemove({ ...(input.id === undefined ? {} : { id: input.id }), system: input.system === true })
          .pipe(Effect.mapError((cause) => projectionFailure(definition, "Removing", cause)))
      if (definition.projection) {
        if (!definition.projection.remove)
          return yield* new RegistryError({ message: `${definition.kind} has no removal adapter` })
        return yield* definition.projection
          .remove(input.sessionID)
          .pipe(Effect.mapError((cause) => projectionFailure(definition, "Removing", cause)))
      }
      const removed = yield* db
        .delete(SessionComponentTable)
        .where(
          and(
            eq(SessionComponentTable.session_id, input.sessionID),
            eq(SessionComponentTable.kind, definition.kind),
            eq(SessionComponentTable.component_id, componentID),
          ),
        )
        .returning({ componentID: SessionComponentTable.component_id })
        .all()
        .pipe(Effect.orDie)
      return removed.length > 0
    })

    return Service.of({
      registerTool: (definition) => {
        const problem = definitionProblem(definition, "tool")
        if (problem) return Effect.fail(new RegistryError({ message: problem }))
        if (definitions.has(definition.kind))
          return Effect.fail(new RegistryError({ message: `Duplicate session component kind: ${definition.kind}` }))
        definitions.set(definition.kind, definition)
        return Effect.void
      },
      definitions: () => Array.from(definitions.values(), infoOf).sort((a, b) => a.kind.localeCompare(b.kind)),
      validate,
      validateRemoval,
      get,
      list,
      put,
      replaceSet,
      remove,
    })
  })

export const layerWith = (kernelDefinitions: ReadonlyArray<AnyDefinition> = []) =>
  Layer.effect(Service, make(kernelDefinitions))

export const layer = layerWith()
export const defaultLayer = layer.pipe(Layer.provide(Database.defaultLayer))

const compiledDefinitions = Effect.gen(function* () {
  const { db } = yield* Database.Service
  const events = yield* EventV2.Service
  const projects = yield* ProjectV2.Service
  const catalog = yield* CatalogStore.Service
  const current = (sessionID: SessionSchema.ID) =>
    db
      .select({
        device: SessionTable.device,
        priority: SessionTable.priority,
        controlBinding: SessionTable.control_binding,
        directory: SessionTable.directory,
        parentID: SessionTable.parent_id,
        model: SessionTable.model,
        agent: SessionTable.agent,
        sessionType: SessionTable.type,
        responder: SessionTable.responder,
        strict: SessionTable.strict,
      })
      .from(SessionTable)
      .where(eq(SessionTable.id, sessionID))
      .get()
      .pipe(Effect.orDie)
  const publishDevice = (sessionID: SessionSchema.ID, device: string | null) =>
    events.publish(SessionEvent.DeviceSwitched, {
      sessionID,
      messageID: SessionMessage.ID.create(),
      timestamp: DateTime.nowUnsafe(),
      device,
    })
  const publishPriority = (sessionID: SessionSchema.ID, priority: number | null) =>
    events.publish(SessionEvent.PrioritySwitched, {
      sessionID,
      messageID: SessionMessage.ID.create(),
      timestamp: DateTime.nowUnsafe(),
      priority,
    })
  const TUNING_COLUMNS = {
    quality: SessionTable.quality,
    affective: SessionTable.affective,
    thinkingBudget: SessionTable.thinking_budget,
    surgicalEdits: SessionTable.surgical_edits,
    askBeforeChanges: SessionTable.ask_before_changes,
    safeMode: SessionTable.safe_mode,
    contextBudget: SessionTable.context_budget,
    shortChat: SessionTable.short_chat,
  } as const satisfies Record<SessionFeature.Name, unknown>
  const TUNING_NAMES = Object.keys(TUNING_COLUMNS) as (keyof typeof TUNING_COLUMNS)[]

  const currentTuning = (sessionID: SessionSchema.ID) =>
    db.select(TUNING_COLUMNS).from(SessionTable).where(eq(SessionTable.id, sessionID)).get().pipe(Effect.orDie)

  const publishFeature = (
    sessionID: SessionSchema.ID,
    feature: (typeof TUNING_NAMES)[number],
    enabled: boolean | null,
  ) =>
    events.publish(SessionEvent.FeatureSwitched, {
      sessionID,
      messageID: SessionMessage.ID.create(),
      timestamp: DateTime.nowUnsafe(),
      feature,
      enabled,
    })

  const publishModel = (sessionID: SessionSchema.ID, model: Model.Ref | null) =>
    events.publish(SessionEvent.ModelSwitched, {
      sessionID,
      messageID: SessionMessage.ID.create(),
      timestamp: DateTime.nowUnsafe(),
      model,
    })
  const publishAgent = (sessionID: SessionSchema.ID, agent: string | null) =>
    events.publish(SessionEvent.AgentSwitched, {
      sessionID,
      messageID: SessionMessage.ID.create(),
      timestamp: DateTime.nowUnsafe(),
      agent,
    })
  const publishType = (sessionID: SessionSchema.ID, sessionType: SessionType.Info | null) =>
    events.publish(SessionEvent.TypeSwitched, {
      sessionID,
      messageID: SessionMessage.ID.create(),
      timestamp: DateTime.nowUnsafe(),
      sessionType,
    })
  const publishResponder = (sessionID: SessionSchema.ID, responder: "nova" | "operator" | null) =>
    events.publish(SessionEvent.ResponderSwitched, {
      sessionID,
      messageID: SessionMessage.ID.create(),
      timestamp: DateTime.nowUnsafe(),
      responder,
    })
  const publishStrict = (sessionID: SessionSchema.ID, strict: SessionStrict.Override | null) =>
    events.publish(SessionEvent.StrictSwitched, {
      sessionID,
      messageID: SessionMessage.ID.create(),
      timestamp: DateTime.nowUnsafe(),
      strict,
    })
  const publishControlBinding = (sessionID: SessionSchema.ID, controlBinding: string | null) =>
    events.publish(SessionEvent.ControlBindingSwitched, {
      sessionID,
      messageID: SessionMessage.ID.create(),
      timestamp: DateTime.nowUnsafe(),
      controlBinding,
    })
  const resolveWorkingFolder = (sessionID: SessionSchema.ID, value: string) =>
    Effect.gen(function* () {
      const row = yield* current(sessionID)
      if (row === undefined) return yield* Effect.fail(new Error(`Session not found: ${sessionID}`))
      const directory = AbsolutePath.make(value)
      const source = yield* projects.resolve(AbsolutePath.make(row.directory))
      const destination = yield* projects.resolve(directory)
      if (source.id !== destination.id)
        return yield* Effect.fail(
          new Error(`Working folder must stay in project ${source.id}; destination belongs to ${destination.id}`),
        )
      return { row, directory, destination }
    })

  return [
    kernelDefinition({
      kind: "device",
      description:
        "A real Device placement for this session. The selected Device must serve the resolved model; an unknown or incompatible pin refuses the turn before provider dispatch. Remove to restore automatic placement.",
      cardinality: "singleton",
      lifetime: "entity",
      version: 1,
      codec: Schema.NonEmptyString,
      projection: {
        get: (sessionID) => current(sessionID).pipe(Effect.map((row) => row?.device ?? undefined)),
        put: (sessionID, value) =>
          Effect.gen(function* () {
            const row = yield* current(sessionID)
            if (row === undefined) return yield* Effect.fail(new Error(`Session not found: ${sessionID}`))
            if (row.device !== value) yield* publishDevice(sessionID, value)
            return undefined
          }),
        remove: (sessionID) =>
          Effect.gen(function* () {
            const row = yield* current(sessionID)
            if (row === undefined) return yield* Effect.fail(new Error(`Session not found: ${sessionID}`))
            if (row.device === null) return false
            yield* publishDevice(sessionID, null)
            return true
          }),
      },
    }),
    kernelDefinition({
      kind: "tuning",
      description:
        "This chat's harness-helper switches — the composer's Tuning panel. Each is a tri-state: true or " +
        "false is this chat's explicit stance, and an absent key INHERITS (the parent chain, then the " +
        "matching global block). Writing replaces the whole set, so a key you leave out returns to inherit; " +
        "remove returns every switch to inherit at once.",
      cardinality: "singleton",
      lifetime: "entity",
      version: 1,
      codec: Tuning,
      removable: true,
      projection: {
        get: (sessionID) =>
          currentTuning(sessionID).pipe(
            Effect.map((row) => {
              if (row === undefined) return undefined
              const value: Record<string, boolean> = {}
              for (const name of TUNING_NAMES) {
                const held = row[name]
                if (held !== null && held !== undefined) value[name] = held
              }
              return Object.keys(value).length === 0 ? undefined : (value as Tuning)
            }),
          ),
        put: (sessionID, value) =>
          Effect.gen(function* () {
            const row = yield* currentTuning(sessionID)
            if (row === undefined) return yield* Effect.fail(new Error(`Session not found: ${sessionID}`))
            for (const name of TUNING_NAMES) {
              const desired = value[name] ?? null
              if ((row[name] ?? null) === desired) continue
              yield* publishFeature(sessionID, name, desired)
            }
            return undefined
          }),
        remove: (sessionID) =>
          Effect.gen(function* () {
            const row = yield* currentTuning(sessionID)
            if (row === undefined) return yield* Effect.fail(new Error(`Session not found: ${sessionID}`))
            let cleared = false
            for (const name of TUNING_NAMES) {
              if ((row[name] ?? null) === null) continue
              yield* publishFeature(sessionID, name, null)
              cleared = true
            }
            return cleared
          }),
      },
    }),
    kernelDefinition({
      kind: "priority",
      description:
        "A positive EEVDF scheduling weight for this session. Higher values receive more device share. Remove to inherit.",
      cardinality: "singleton",
      lifetime: "entity",
      version: 1,
      codec: Schema.Finite.check(Schema.isGreaterThan(0)),
      projection: {
        get: (sessionID) => current(sessionID).pipe(Effect.map((row) => row?.priority ?? undefined)),
        put: (sessionID, value) =>
          Effect.gen(function* () {
            const row = yield* current(sessionID)
            if (row === undefined) return yield* Effect.fail(new Error(`Session not found: ${sessionID}`))
            if (row.priority !== value) yield* publishPriority(sessionID, value)
            return undefined
          }),
        remove: (sessionID) =>
          Effect.gen(function* () {
            const row = yield* current(sessionID)
            if (row === undefined) return yield* Effect.fail(new Error(`Session not found: ${sessionID}`))
            if (row.priority === null) return false
            yield* publishPriority(sessionID, null)
            return true
          }),
      },
    }),
    kernelDefinition({
      kind: "control_binding",
      description:
        "The controlled surface. Use `x11-sandbox:<encoded-display>` for an isolated display. A real desktop requires an exact app grant: `x11-window:<encoded-display>:<window-id>:<pid>:<encoded-WM_CLASS>` or `windows-window:<HWND>:<pid>:<encoded-executable>`. A plain display is never accepted. Descendants inherit it; remove to fall back to the sandbox-only instance default.",
      cardinality: "singleton",
      lifetime: "entity",
      version: 1,
      codec: Schema.NonEmptyString,
      projection: {
        get: (sessionID) => current(sessionID).pipe(Effect.map((row) => row?.controlBinding ?? undefined)),
        put: (sessionID, value) =>
          Effect.gen(function* () {
            const row = yield* current(sessionID)
            if (row === undefined) return yield* Effect.fail(new Error(`Session not found: ${sessionID}`))
            if (row.controlBinding !== value) yield* publishControlBinding(sessionID, value)
            return undefined
          }),
        remove: (sessionID) =>
          Effect.gen(function* () {
            const row = yield* current(sessionID)
            if (row === undefined) return yield* Effect.fail(new Error(`Session not found: ${sessionID}`))
            if (row.controlBinding === null) return false
            yield* publishControlBinding(sessionID, null)
            return true
          }),
      },
    }),
    kernelDefinition({
      kind: "model",
      description:
        "The model answering this session. Descendants inherit it unless they override. It is validated against the catalog, so a model that is not served cannot be set.",
      cardinality: "singleton",
      lifetime: "entity",
      version: 1,
      codec: Model.Ref,
      removable: true,
      projection: {
        get: (sessionID) =>
          current(sessionID).pipe(Effect.map((row) => (row?.model ?? undefined) as Model.Ref | undefined)),
        validate: (_sessionID, value) =>
          Effect.gen(function* () {
            const stored = yield* catalog.providers()
            const layers = stored[value.providerID]
            if (!layers?.some((layer) => layer.models?.[value.id] !== undefined))
              return yield* Effect.fail(
                new Error(`No model ${value.providerID}/${value.id} in this instance's catalog`),
              )
          }),
        put: (sessionID, value) =>
          Effect.gen(function* () {
            const row = yield* current(sessionID)
            if (row === undefined) return yield* Effect.fail(new Error(`Session not found: ${sessionID}`))
            const same =
              row.model?.id === value.id &&
              row.model?.providerID === value.providerID &&
              (row.model?.variant ?? undefined) === value.variant
            if (!same) yield* publishModel(sessionID, value)
            return undefined
          }),
        remove: (sessionID) =>
          Effect.gen(function* () {
            const row = yield* current(sessionID)
            if (row === undefined) return yield* Effect.fail(new Error(`Session not found: ${sessionID}`))
            if (row.model === null || row.model === undefined) return false
            yield* publishModel(sessionID, null)
            return true
          }),
      },
    }),
    kernelDefinition({
      kind: "agent",
      description:
        "The agent identity driving this session — its base prompt, tools and permissions. READ-ONLY to an agent: only the host may change identity, and a root chat must always keep an owner. Descendants inherit it unless they override.",
      cardinality: "singleton",
      lifetime: "entity",
      version: 1,
      codec: Schema.NonEmptyString,
      validateWrite: ({ system }) =>
        system
          ? Effect.void
          : Effect.fail(
              new Error(
                "A session's agent identity is assigned by the host, not by the agent: changing it could widen organization authority or expose another colleague's private context.",
              ),
            ),
      validateRemove: ({ system }) =>
        system
          ? Effect.void
          : Effect.fail(
              new Error(
                "A session's agent identity is assigned by the host, not by the agent: clearing it could erase the chat's owner or inherit a different identity.",
              ),
            ),
      removable: true,
      projection: {
        get: (sessionID) => current(sessionID).pipe(Effect.map((row) => row?.agent ?? undefined)),
        put: (sessionID, value) =>
          Effect.gen(function* () {
            const row = yield* current(sessionID)
            if (row === undefined) return yield* Effect.fail(new Error(`Session not found: ${sessionID}`))
            if (row.agent !== value) yield* publishAgent(sessionID, value)
            return undefined
          }),
        remove: (sessionID) =>
          Effect.gen(function* () {
            const row = yield* current(sessionID)
            if (row === undefined) return yield* Effect.fail(new Error(`Session not found: ${sessionID}`))
            if (row.parentID === null || row.parentID === undefined)
              return yield* Effect.fail(new Error("A root session must keep its agent owner"))
            if (row.agent === null || row.agent === undefined) return false
            yield* publishAgent(sessionID, null)
            return true
          }),
      },
    }),
    kernelDefinition({
      kind: "session_type",
      description:
        "This chat's kernel thread type — interactive, sub-agent or goal-oriented. READ-ONLY to an agent: it is set by the person driving the chat.",
      cardinality: "singleton",
      lifetime: "entity",
      version: 1,
      codec: SessionType.Info,
      removable: true,
      validateWrite: ({ system }) =>
        system
          ? Effect.void
          : Effect.fail(
              new Error(
                "A session's type is set by the person driving the chat, not by the agent: declaring yourself attended would lift the unattended confinement stance.",
              ),
            ),
      validateRemove: ({ system }) =>
        system
          ? Effect.void
          : Effect.fail(
              new Error(
                "A session's type is set by the person driving the chat, not by the agent: clearing it would lift the unattended confinement stance.",
              ),
            ),
      projection: {
        get: (sessionID) => current(sessionID).pipe(Effect.map((row) => row?.sessionType ?? undefined)),
        put: (sessionID, value) =>
          Effect.gen(function* () {
            const row = yield* current(sessionID)
            if (row === undefined) return yield* Effect.fail(new Error(`Session not found: ${sessionID}`))
            if (row.sessionType !== value) yield* publishType(sessionID, value)
            return undefined
          }),
        remove: (sessionID) =>
          Effect.gen(function* () {
            const row = yield* current(sessionID)
            if (row === undefined) return yield* Effect.fail(new Error(`Session not found: ${sessionID}`))
            if (row.sessionType === null || row.sessionType === undefined) return false
            yield* publishType(sessionID, null)
            return true
          }),
      },
    }),
    kernelDefinition({
      kind: "responder",
      description:
        'Who answers on our side of this chat: "nova" (the agent) or "operator" (a human has taken over, so the agent stops auto-responding). An agent may hand control to a human; only a human hands it back.',
      cardinality: "singleton",
      lifetime: "entity",
      version: 1,
      codec: Schema.Literals(["nova", "operator"]),
      removable: true,
      validateWrite: ({ value, system }) =>
        system || value === "operator"
          ? Effect.void
          : Effect.fail(
              new Error(
                "A human has taken over this chat. You can hand control to a person, but only a person hands it back.",
              ),
            ),
      validateRemove: ({ system }) =>
        system
          ? Effect.void
          : Effect.fail(
              new Error(
                "A human has taken over this chat. You can hand control to a person, but only a person hands it back.",
              ),
            ),
      projection: {
        get: (sessionID) => current(sessionID).pipe(Effect.map((row) => row?.responder ?? undefined)),
        put: (sessionID, value) =>
          Effect.gen(function* () {
            const row = yield* current(sessionID)
            if (row === undefined) return yield* Effect.fail(new Error(`Session not found: ${sessionID}`))
            if (row.responder !== value) yield* publishResponder(sessionID, value)
            return undefined
          }),
        remove: (sessionID) =>
          Effect.gen(function* () {
            const row = yield* current(sessionID)
            if (row === undefined) return yield* Effect.fail(new Error(`Session not found: ${sessionID}`))
            if (row.responder === null || row.responder === undefined) return false
            yield* publishResponder(sessionID, null)
            return true
          }),
      },
    }),
    kernelDefinition({
      kind: "strict",
      description:
        "This chat's Strict-harness override: whether the deterministic step-tree engine drives the turn, and its attempt/wall-clock bounds. Remove to inherit the parent chain, then the instance setting.",
      cardinality: "singleton",
      lifetime: "entity",
      version: 1,
      codec: SessionStrict.Override,
      removable: true,
      projection: {
        get: (sessionID) => current(sessionID).pipe(Effect.map((row) => row?.strict ?? undefined)),
        put: (sessionID, value) =>
          Effect.gen(function* () {
            const row = yield* current(sessionID)
            if (row === undefined) return yield* Effect.fail(new Error(`Session not found: ${sessionID}`))
            yield* publishStrict(sessionID, value)
            return undefined
          }),
        remove: (sessionID) =>
          Effect.gen(function* () {
            const row = yield* current(sessionID)
            if (row === undefined) return yield* Effect.fail(new Error(`Session not found: ${sessionID}`))
            if (row.strict === null) return false
            yield* publishStrict(sessionID, null)
            return true
          }),
      },
    }),
    GoalDefinition,
    DurableItemDefinition,
    DurablePromptDefinition,
    CoordinationPromptDefinition,
    TodoPromptDefinition,
    PlanDefinition,
    ObservationDefinition,
    kernelDefinition({
      kind: "missing_working_folder",
      description:
        "The vanished working folder automatic recovery moved this session out of. It remains readable so the original folder can still find the chat, and clears when the session is deliberately moved.",
      cardinality: "singleton",
      lifetime: "entity",
      version: 1,
      codec: AbsolutePath,
      removable: false,
      validateWrite: ({ system }) =>
        system ? Effect.void : Effect.fail(new Error("missing_working_folder is maintained by recovery")),
      projection: {
        get: (sessionID) => SessionLocationRecovery.get(db, sessionID),
        put: (sessionID, value) => SessionLocationRecovery.record(db, sessionID, value),
      },
    }),
    kernelDefinition({
      kind: "working_folder",
      description:
        "The absolute working folder for this session. Moving re-derives project identity and the next turn's permission scope. It cannot be removed. READ-ONLY to an agent: the project a colleague works in is chosen by the user or a superior officer.",
      cardinality: "singleton",
      lifetime: "entity",
      version: 1,
      codec: AbsolutePath,
      removable: false,
      validateWrite: ({ system }) =>
        system
          ? Effect.void
          : Effect.fail(
              new Error(
                "A session's working folder (its project) is chosen by the user or a superior officer, not by the agent working inside it.",
              ),
            ),
      projection: {
        get: (sessionID) =>
          current(sessionID).pipe(Effect.map((row) => (row === undefined ? undefined : AbsolutePath.make(row.directory)))),
        validate: (sessionID, value) => resolveWorkingFolder(sessionID, value).pipe(Effect.asVoid),
        put: (sessionID, value) =>
          Effect.gen(function* () {
            const { row, directory, destination } = yield* resolveWorkingFolder(sessionID, value)
            if (row.directory === directory) return
            yield* events.publish(SessionEvent.Moved, {
              sessionID,
              location: { directory },
              subdirectory: RelativePath.make(path.relative(destination.directory, directory).replaceAll("\\", "/")),
              timestamp: DateTime.nowUnsafe(),
            })
          }),
      },
    }),
  ]
})

export const kernelLayer = Layer.effect(Service, compiledDefinitions.pipe(Effect.flatMap(make)))
export const node = makeGlobalNode({
  service: Service,
  layer: kernelLayer,
  deps: [Database.node, EventV2.node, ProjectV2.node, CatalogStore.node],
})
