
import { AgentV2 } from "@novaclaw/core/agent"
import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { DateTime, Effect, Layer } from "effect"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { EventV2 } from "@novaclaw/core/event"
import { Location } from "@novaclaw/core/location"
import { ProjectV2 } from "@novaclaw/core/project"
import { AbsolutePath } from "@novaclaw/core/schema"
import { SessionV2 } from "@novaclaw/core/session"
import {
  EFFECTIVE_CONFIG_DEFAULTS,
  resolveSessionConfig,
  SESSION_CONFIG_FIELDS,
  SESSION_CONFIG_FORK_FIELDS,
  sessionToConfig,
  type SessionLike,
} from "@novaclaw/core/session/config-resolve"
import { SessionExecution } from "@novaclaw/core/session/execution"
import { fromRow } from "@novaclaw/core/session/info"
import { SessionProjector } from "@novaclaw/core/session/projector"
import { SessionSchema } from "@novaclaw/core/session/schema"
import type { SessionTable } from "@novaclaw/core/session/sql"
import { SessionStore } from "@novaclaw/core/session/store"
import { SessionFeature } from "@novaclaw/schema/session-feature"
import { testEffect } from "./lib/effect"

const rootAgent = AgentV2.ID.make("build")

const projects = Layer.succeed(
  ProjectV2.Service,
  ProjectV2.Service.of({ resolve: (directory) => Effect.succeed({ id: ProjectV2.ID.global, directory }) }),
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


describe("safe mode — the session column", () => {
  it.effect("survives create → row → Info", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const created = yield* session.create({ location, agent: rootAgent, safeMode: true })
      const stored = yield* session.get(created.id)
      expect(stored.safeMode, "safeMode did not survive create — a RESTRICTION was lost").toBe(true)
      expect((yield* resolveFor(created.id)).safeMode).toBe(true)
    }),
  )

  it.effect("the Tuning switch writes it, and clearing returns it to inherit", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const created = yield* session.create({ location, agent: rootAgent })
      expect((yield* session.get(created.id)).safeMode, "a fresh session must not be born opted-in").toBeUndefined()

      yield* session.switchFeature({ sessionID: created.id, feature: "safeMode", enabled: true })
      expect((yield* session.get(created.id)).safeMode).toBe(true)
      expect((yield* resolveFor(created.id)).safeMode).toBe(true)

      yield* session.switchFeature({ sessionID: created.id, feature: "safeMode", enabled: null })
      expect((yield* session.get(created.id)).safeMode).toBeUndefined()
      expect((yield* resolveFor(created.id)).safeMode).toBeUndefined()
    }),
  )

  it.effect("a child inherits a parent's ON and cannot shed it by saying nothing", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const parent = yield* session.create({ location, agent: rootAgent })
      yield* session.switchFeature({ sessionID: parent.id, feature: "safeMode", enabled: true })
      const child = yield* session.create({ location, agent: rootAgent, parentID: parent.id })

      expect((yield* session.get(child.id)).safeMode, "the child's own row declares nothing").toBeUndefined()
      expect((yield* resolveFor(child.id)).safeMode, "…but it resolves to the parent's ON").toBe(true)
    }),
  )

  it.effect("a fork of a safe-mode chain comes back in safe mode", () =>
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      const parent = yield* session.create({ location, agent: rootAgent })
      yield* session.switchFeature({ sessionID: parent.id, feature: "safeMode", enabled: true })
      const child = yield* session.create({ location, agent: rootAgent, parentID: parent.id })

      const forked = yield* session.fork({ sessionID: child.id })
      const stored = yield* session.get(forked.id)
      expect(stored.parentID, "a fork is a BRANCH of its source").toBe(child.id)
      expect(stored.safeMode, "the fork returned LESS restricted than its source (ruling 8)").toBe(true)
      expect((yield* resolveFor(forked.id)).safeMode).toBe(true)
    }),
  )
})

describe("safe mode — the descriptor and the row inverse", () => {
  test("`SESSION_CONFIG_FIELDS` classifies it `resolved`, so `fork` carries it", () => {
    expect(SESSION_CONFIG_FIELDS.safeMode.column).toBe("safe_mode")
    expect(SESSION_CONFIG_FORK_FIELDS).toContain("safeMode")
    expect(sessionToConfig({ id: "ses_probe", safeMode: true } as unknown as SessionLike).safeMode).toBe(true)
  })

  test("`sessionRow` → `fromRow` round-trips it, and absence stays absence", () => {
    const now = DateTime.makeUnsafe(1_700_000_000_000)
    const base = {
      slug: "safe-mode",
      version: "0.0.0-test",
      title: "Safe mode fixture",
      location: { directory: "C:/tmp/safe-mode" } as SessionSchema.Info["location"],
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: now, updated: now },
    }
    const roundTrip = (info: SessionSchema.Info) =>
      fromRow(SessionProjector.sessionRow(info) as unknown as typeof SessionTable.$inferSelect)

    const on = roundTrip(
      SessionSchema.Info.make({ ...base, id: SessionSchema.ID.make("ses_safemodeon000000000000"), safeMode: true }),
    )
    expect(on.safeMode, "safeMode did not survive sessionRow → fromRow — a RESTRICTION was lost").toBe(true)

    const bare = roundTrip(
      SessionSchema.Info.make({ ...base, id: SessionSchema.ID.make("ses_safemodebare0000000000") }),
    )
    expect(bare.safeMode, "the round trip INVENTED a restriction nobody asked for").toBeUndefined()
  })
})


const ROOT = path.join(import.meta.dir, "..", "..", "..")
const COMPOSER = path.join(ROOT, "packages", "app", "src", "components", "composer", "features-control.tsx")
const EN = path.join(ROOT, "packages", "app", "src", "i18n", "en.ts")
const JAIL = path.join(ROOT, "packages", "core", "src", "agent-jail.ts")

const read = (file: string) => {
  const text = fs.readFileSync(file, "utf8")
  expect(text.length, `${file} is empty or missing — has it moved?`).toBeGreaterThan(200)
  return text
}

const renderedFeatures = (): string[] => {
  const source = read(COMPOSER)
  const block = /const COMPOSER_FEATURES: readonly ComposerFeature\[\] = \[([\s\S]*?)\]/.exec(source)
  expect(block, "COMPOSER_FEATURES is not where this test expects it in features-control.tsx").not.toBeNull()
  return [...block![1]!.matchAll(/"([A-Za-z]+)"/g)].map((match) => match[1]!)
}

const featureCopyKeys = (): Set<string> => {
  const source = read(EN)
  return new Set(
    [...source.matchAll(/"prompt\.features\.([A-Za-z]+)\.(title|description)"/g)].map((m) => `${m[1]}.${m[2]}`),
  )
}

describe("safe mode — the control the deny message promises actually exists", () => {
  test("the deny message still points at the Tuning controls (the premise of the checks below)", () => {
    const jail = read(JAIL)
    expect(jail, "denyMessage no longer names Safe mode — re-aim these checks at whatever replaced it").toContain(
      "Turn Safe mode off in this chat's Tuning controls",
    )
  })

  test("`safeMode` is on the Tuning panel", () => {
    expect(renderedFeatures(), "the product tells the user to turn off a switch that is not there").toContain(
      "safeMode",
    )
  })

  test("every feature the panel renders is a kernel feature name", () => {
    const names = new Set<string>(SessionFeature.Name.literals)
    const unknown = renderedFeatures().filter((feature) => !names.has(feature))
    expect(unknown.join(", "), "the panel renders a switch the kernel would reject").toBe("")
  })

  test("every kernel feature name has readable words in `en`", () => {
    const copy = featureCopyKeys()
    const missing = SessionFeature.Name.literals.flatMap((name) =>
      ["title", "description"]
        .filter((part) => !copy.has(`${name}.${part}`))
        .map((part) => `prompt.features.${name}.${part}`),
    )
    expect(missing.join("\n"), "add these to packages/app/src/i18n/en.ts").toBe("")
  })
})
