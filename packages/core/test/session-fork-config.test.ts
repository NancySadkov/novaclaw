
import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { AgentV2 } from "@novaclaw/core/agent"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { EventV2 } from "@novaclaw/core/event"
import { Location } from "@novaclaw/core/location"
import { ModelV2 } from "@novaclaw/core/model"
import { ProjectV2 } from "@novaclaw/core/project"
import { ProviderV2 } from "@novaclaw/core/provider"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SessionV2 } from "@novaclaw/core/session"
import {
  EFFECTIVE_CONFIG_DEFAULTS,
  forkOverrides,
  isRowCarried,
  resolveSessionConfig,
  SESSION_CONFIG_FIELD_KEYS,
  SESSION_CONFIG_FIELDS,
  SESSION_CONFIG_FORK_FIELDS,
  sessionToConfig,
  type SessionConfig,
  type SessionLike,
} from "@novaclaw/core/session/config-resolve"
import { SessionExecution } from "@novaclaw/core/session/execution"
import { SessionProjector } from "@novaclaw/core/session/projector"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { SessionStore } from "@novaclaw/core/session/store"
import { testEffect } from "./lib/effect"

const rootAgent = AgentV2.ID.make("build")

const projects = Layer.succeed(
  ProjectV2.Service,
  ProjectV2.Service.of({
    resolve: (directory) => Effect.succeed({ id: ProjectV2.ID.global, directory }),
  }),
)
const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Database.node, EventV2.node, SessionProjector.node, SessionStore.node, SessionV2.node]),
    [
      [ProjectV2.node, projects],
      [SessionExecution.node, SessionExecution.noopLayer],
    ],
  ),
)
const location = Location.Ref.make({ directory: AbsolutePath.make("/project") })

const resolveFor = (sessionID: SessionSchema.ID) =>
  Effect.gen(function* () {
    const store = yield* SessionStore.Service
    return yield* resolveSessionConfig(EFFECTIVE_CONFIG_DEFAULTS, sessionID, (id) =>
      store.get(SessionSchema.ID.make(id)),
    )
  })

const expectField = (label: string, actual: unknown, expected: unknown) =>
  expect(`${label}=${JSON.stringify(actual)}`).toBe(`${label}=${JSON.stringify(expected)}`)

const createFullyConfigured = (session: SessionV2.Interface, parentID?: SessionSchema.ID) =>
  Effect.gen(function* () {
    const created = yield* session.create({
      location,
      parentID,
      agent: AgentV2.ID.make("plan"),
      model: ModelV2.Ref.make({ id: ModelV2.ID.make("qwen"), providerID: ProviderV2.ID.make("dgx-spark") }),
      device: "spark",
      controlBinding: ":99",
      type: "goal-oriented",
      priority: 7,
      permissionMode: "plan",
      strict: { enabled: true, attempts: 3 },
      introspection: true,
      quality: true,
      affective: true,
    })
    yield* session.switchResponder({ sessionID: created.id, responder: "operator" })
    yield* session.switchFeature({ sessionID: created.id, feature: "thinkingBudget", enabled: true })
    yield* session.switchFeature({ sessionID: created.id, feature: "surgicalEdits", enabled: true })
    yield* session.switchFeature({ sessionID: created.id, feature: "askBeforeChanges", enabled: true })
    yield* session.switchFeature({ sessionID: created.id, feature: "safeMode", enabled: true })
    yield* session.switchFeature({ sessionID: created.id, feature: "contextBudget", enabled: true })
    yield* session.switchFeature({ sessionID: created.id, feature: "contextBudget", enabled: false })
    yield* session.switchFeature({ sessionID: created.id, feature: "shortChat", enabled: true })
    return yield* session.get(created.id)
  })

describe("SESSION_CONFIG_FIELDS — the descriptor is honest about what a row carries", () => {
  it.effect("classifies a field `resolved` exactly when the resolve fold maps it", () =>
    Effect.sync(() => {
      const everything = {
        id: "ses_probe",
        model: { providerID: "p", id: "m", variant: "v" },
        agent: "a",
        type: "goal-oriented",
        priority: 1,
        responder: "operator",
        permissionMode: "plan",
        permissionRules: [{ action: "bash", resource: "*", effect: "deny" }],
        introspection: true,
        quality: true,
        affective: true,
        thinkingBudget: true,
        surgicalEdits: true,
        askBeforeChanges: true,
        safeMode: true,
        contextBudget: true,
        memory: true,
        shortChat: true,
        strict: { enabled: true },
        device: "spark",
        controlBinding: ":99",
        tools: ["bash"],
      } as unknown as SessionLike
      const mapped = sessionToConfig(everything) as Record<string, unknown>
      for (const key of SESSION_CONFIG_FIELD_KEYS)
        expectField(`sessionToConfig maps ${key}`, mapped[key] !== undefined, isRowCarried(key))
      expect(Object.keys(mapped).filter((key) => !(key in SESSION_CONFIG_FIELDS))).toEqual([])
    }),
  )

  it.effect("covers every SessionConfig field (no field left unclassified)", () =>
    Effect.sync(() => {
      for (const key of SESSION_CONFIG_FIELD_KEYS) expect(SESSION_CONFIG_FIELDS[key]).toBeDefined()
    }),
  )

  it.effect("no two config fields claim the same session column", () =>
    Effect.sync(() => {
      const byColumn = new Map<string, string[]>()
      for (const key of SESSION_CONFIG_FIELD_KEYS) {
        const column = SESSION_CONFIG_FIELDS[key].column
        if (column === undefined) continue
        byColumn.set(column, [...(byColumn.get(column) ?? []), key])
      }
      expect([...byColumn].filter(([, keys]) => keys.length > 1)).toEqual([])
      expect(byColumn.size).toBe(SESSION_CONFIG_FORK_FIELDS.length)
      expect(byColumn.size).toBeGreaterThan(0)
    }),
  )

  it.effect("no SessionConfig field is parked outside the row (the absent-from-row set is empty)", () =>
    Effect.sync(() => {
      expect(SESSION_CONFIG_FIELD_KEYS.filter((key) => !isRowCarried(key))).toEqual([])
      expect(SESSION_CONFIG_FORK_FIELDS.length).toBe(SESSION_CONFIG_FIELD_KEYS.length)
    }),
  )
})

describe("forkOverrides — the pure fold", () => {
  const parent: SessionConfig = { permissionMode: "plan", type: "goal-oriented" }
  const child: SessionConfig = { permissionMode: "yolo", agent: "build" }

  it.effect("materialises what the CHAIN declared, not what the row declared", () =>
    Effect.sync(() => {
      const overrides = forkOverrides([parent, child])
      expectField("type", overrides.type, "goal-oriented")
      expectField("agent", overrides.agent, "build")
    }),
  )

  it.effect("the raw row would be strictly less restricted (why ruling 8 forbids it)", () =>
    Effect.sync(() => {
      const overrides = forkOverrides([parent, child])
      const rawRow = child
      expectField("chain-resolved permissionMode", overrides.permissionMode, "plan")
      expectField("raw-row permissionMode", rawRow.permissionMode, "yolo")
      expect(overrides).not.toEqual(rawRow)
    }),
  )

  it.effect("leaves undeclared fields ABSENT rather than stamping the defaults in", () =>
    Effect.sync(() => {
      expect(forkOverrides([{}, {}])).toEqual({})
      expect(forkOverrides([])).toEqual({})
      const only = forkOverrides([{ agent: "build" }])
      expect(Object.keys(only)).toEqual(["agent"])
      expectField("type not materialised", only.type, undefined)
      expectField("permissionMode not materialised", only.permissionMode, undefined)
    }),
  )
})

describe("SessionV2.fork — the fork carries the source's resolved config", () => {
  it.effect("carries every carried field of a fully-configured ROOT, through a real DB", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const source = yield* createFullyConfigured(session)

      for (const key of SESSION_CONFIG_FORK_FIELDS)
        expectField(`fixture configures ${key}`, (source as Record<string, unknown>)[key] !== undefined, true)

      const forked = yield* session.fork({ sessionID: source.id })
      const stored = yield* session.get(forked.id)

      for (const key of SESSION_CONFIG_FORK_FIELDS)
        expectField(`fork row carries ${key}`, (stored as Record<string, unknown>)[key] !== undefined, true)

      const sourceConfig = yield* resolveFor(source.id)
      const forkConfig = yield* resolveFor(forked.id)
      for (const key of SESSION_CONFIG_FIELD_KEYS) expectField(`resolved ${key}`, forkConfig[key], sourceConfig[key])

      expectField("fork hangs off its source", stored.parentID, source.id)
      expectField("fork carries the source's owner", stored.agent, source.agent)
    }),
  )

  it.effect("carries the PARENT's config when forking a child that declares none of its own", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const parent = yield* createFullyConfigured(session)
      const child = yield* session.create({ location, agent: rootAgent, parentID: parent.id })

      const forked = yield* session.fork({ sessionID: child.id })
      const stored = yield* session.get(forked.id)

      for (const key of SESSION_CONFIG_FORK_FIELDS)
        expectField(`fork of a child carries ${key}`, (stored as Record<string, unknown>)[key] !== undefined, true)
      const childConfig = yield* resolveFor(child.id)
      const forkConfig = yield* resolveFor(forked.id)
      for (const key of SESSION_CONFIG_FIELD_KEYS) expectField(`resolved ${key}`, forkConfig[key], childConfig[key])
    }),
  )

  it.effect("never returns less restricted than its source (narrowing survives the fork)", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const parent = yield* session.create({
        location,
        agent: rootAgent,
        permissionMode: "plan",
        type: "goal-oriented",
      })
      yield* session.switchFeature({ sessionID: parent.id, feature: "askBeforeChanges", enabled: true })
      yield* session.switchFeature({ sessionID: parent.id, feature: "surgicalEdits", enabled: true })
      yield* session.switchFeature({ sessionID: parent.id, feature: "safeMode", enabled: true })
      const child = yield* session.create({ location, agent: rootAgent, parentID: parent.id, permissionMode: "yolo" })
      const childRow = yield* session.get(child.id)
      expectField("the child's RAW row asks for", childRow.permissionMode, "yolo")

      const forked = yield* session.fork({ sessionID: child.id })
      const stored = yield* session.get(forked.id)

      expectField("fork row permissionMode", stored.permissionMode, "plan")
      expectField("fork row type (attendance)", stored.type, "goal-oriented")
      expectField("fork row askBeforeChanges", stored.askBeforeChanges, true)
      expectField("fork row surgicalEdits", stored.surgicalEdits, true)
      expectField("fork row safeMode", stored.safeMode, true)
      expectField("fork resolves to", (yield* resolveFor(forked.id)).permissionMode, "plan")
    }),
  )

  it.effect("does not materialise defaults for a session whose chain declared nothing", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const source = yield* session.create({ location, agent: rootAgent })

      const forked = yield* session.fork({ sessionID: source.id })
      const stored = yield* session.get(forked.id)

      for (const key of SESSION_CONFIG_FORK_FIELDS) {
        if (key === "agent") {
          expectField("a fork carries its source's agent", (stored as Record<string, unknown>)[key], rootAgent)
          continue
        }
        expectField(`bare fork leaves ${key} absent`, (stored as Record<string, unknown>)[key], undefined)
      }
    }),
  )
})
