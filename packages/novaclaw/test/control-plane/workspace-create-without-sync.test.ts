import { describe, expect } from "bun:test"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { Effect, Layer } from "effect"
import { Database } from "@novaclaw/core/database/database"
import { ProjectV2 } from "@novaclaw/core/project"
import { Ripgrep } from "@novaclaw/core/ripgrep"
import { AbsolutePath } from "@novaclaw/core/schema"
import { GlobalBus, type GlobalEvent } from "../../src/bus/global"
import { registerAdapter } from "../../src/control-plane/adapters"
import type { WorkspaceAdapter } from "../../src/control-plane/types"
import { Workspace } from "../../src/control-plane/workspace"
import { resetDatabase } from "../fixture/db"
import { tmpdirScoped } from "../fixture/fixture"
import { workspaceLayerWithRuntimeFlags } from "../fixture/workspace"
import { testEffect } from "../lib/effect"


const localAdapter = (directory: string): WorkspaceAdapter => ({
  name: "Local Test",
  description: "Create a local test workspace",
  configure: (info) => ({ ...info, name: "local-test", directory }),
  create: async () => {
    await mkdir(directory, { recursive: true })
  },
  async remove() {},
  target: () => ({ type: "local" as const, directory }),
})

const testStateLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* Effect.promise(() => resetDatabase())
    yield* Effect.addFinalizer(() => Effect.promise(() => resetDatabase()))
  }),
)

const suite = (experimentalWorkspaces: boolean) =>
  testEffect(
    Layer.mergeAll(
      testStateLayer,
      Database.defaultLayer,
      ProjectV2.defaultLayer,
      workspaceLayerWithRuntimeFlags({ experimentalWorkspaces }),
    ).pipe(Layer.provide(Ripgrep.defaultLayer)),
  )

const resolveOrigin = (dir: string) =>
  Effect.gen(function* () {
    const projects = yield* ProjectV2.Service
    return (yield* projects.resolve(AbsolutePath.make(dir))).id
  })

const timedCreate = (input: { dir: string; type: string }) =>
  Effect.gen(function* () {
    const directory = path.join(input.dir, `.${input.type}`)
    const origin = yield* resolveOrigin(input.dir)
    registerAdapter(origin, input.type, localAdapter(directory))
    const workspace = yield* Workspace.Service

    const statuses: string[] = []
    const listen = (event: GlobalEvent) => {
      if (event.payload.type === Workspace.Event.Status.type) statuses.push(String(event.workspace))
    }
    GlobalBus.on("event", listen)
    yield* Effect.addFinalizer(() => Effect.sync(() => GlobalBus.off("event", listen)))

    const started = Date.now()
    const info = yield* workspace.create({ type: input.type, branch: null, extra: null, origin })
    return { info, elapsed: Date.now() - started, directory, statuses }
  })

const PROMPT_MS = 2_000

describe("Workspace.create with experimental workspaces OFF", () => {
  const it = suite(false)

  it.live("reports the creation it actually performed, as a success, promptly", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped({ git: true })
      const { info, elapsed, statuses } = yield* timedCreate({ dir, type: "local-flag-off" })

      expect(info.id).toBeTruthy()
      expect(info.type).toBe("local-flag-off")

      const stored = yield* Workspace.use.get(info.id)
      expect(stored?.id).toBe(info.id)

      expect(statuses).not.toContain(String(info.id))

      expect(elapsed).toBeLessThan(PROMPT_MS)
    }),
  )
})

describe("Workspace.create with experimental workspaces ON", () => {
  const it = suite(true)

  it.live("the enabled path still publishes its status and still reports success", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped({ git: true })
      const { info, elapsed, statuses } = yield* timedCreate({ dir, type: "local-flag-on" })

      expect(info.id).toBeTruthy()
      const stored = yield* Workspace.use.get(info.id)
      expect(stored?.id).toBe(info.id)

      expect(statuses).toContain(String(info.id))

      expect(elapsed).toBeLessThan(PROMPT_MS)
    }),
  )
})
