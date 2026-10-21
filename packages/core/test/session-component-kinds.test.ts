import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { Database } from "@novaclaw/core/database/database"
import { EventV2 } from "@novaclaw/core/event"
import { ProviderV2 } from "@novaclaw/core/provider"
import { SessionComponentRegistry } from "@novaclaw/core/session/component-registry"
import { SessionComponentTier } from "@novaclaw/core/session/component-tier"
import { SessionProjector } from "@novaclaw/core/session/projector"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { SessionTable } from "@novaclaw/core/session/sql"


let sequence = 0

const withRegistry = <A, E, R>(
  body: (input: {
    readonly registry: SessionComponentRegistry.Interface
    readonly sessionID: SessionSchema.ID
  }) => Effect.Effect<A, E, R>,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const sessionID = SessionSchema.ID.make(`ses_component_kind_${++sequence}`)
      yield* db
        .insert(SessionTable)
        .values({
          id: sessionID,
          slug: String(sessionID),
          directory: process.cwd(),
          title: "component kinds",
          version: "test",
        })
        .run()
        .pipe(Effect.orDie)
      return yield* body({ registry: yield* SessionComponentRegistry.Service, sessionID })
    }).pipe(
      Effect.provide(
        AppNodeBuilder.build(
          LayerNode.group([
            SessionComponentRegistry.node,
            SessionProjector.node,
            CatalogStore.node,
            Database.node,
            EventV2.node,
          ]),
        ),
      ),
      Effect.scoped,
    ) as Effect.Effect<A>,
  )

describe("the five fields that were not components", () => {
  test("all five are compiled kinds with a cross-read tier", () => {
    for (const kind of ["model", "agent", "session_type", "responder", "strict"] as const) {
      expect(SessionComponentRegistry.KERNEL_KIND_NAMES, `${kind} is not a compiled kind`).toContain(kind)
      expect(SessionComponentTier.CROSS_READ_KIND_TIERS[kind], `${kind} has no cross-read tier`).toBeDefined()
    }
  })

  test("🔴 an agent cannot write its own session type", async () => {
    const failure = await withRegistry(({ registry, sessionID }) =>
      registry.put({ sessionID, kind: "session_type", value: "interactive" }).pipe(Effect.flip),
    )
    expect(String((failure as { message?: string }).message)).toMatch(/set by the person driving the chat/)

    const written = await withRegistry(({ registry, sessionID }) =>
      registry.put({ sessionID, kind: "session_type", value: "goal-oriented", system: true }),
    )
    expect(written.value).toBe("goal-oriented")
  })

  test("🔴 an agent may hand control to a human, and may not take it back", async () => {
    const standDown = await withRegistry(({ registry, sessionID }) =>
      registry.put({ sessionID, kind: "responder", value: "operator" }),
    )
    expect(standDown.value).toBe("operator")

    const takeBack = await withRegistry(({ registry, sessionID }) =>
      registry.put({ sessionID, kind: "responder", value: "nova" }).pipe(Effect.flip),
    )
    expect(String((takeBack as { message?: string }).message)).toMatch(/only a person hands it back/)
  })

  test("a model that this instance cannot serve is refused at the WRITE", async () => {
    const failure = await withRegistry(({ registry, sessionID }) =>
      registry
        .put({ sessionID, kind: "model", value: { providerID: "nowhere", id: "no-such-model" } })
        .pipe(Effect.flip),
    )
    expect(String((failure as { message?: string }).message)).toMatch(/catalog/)
  })

  test("a model the catalog carries is accepted", async () => {
    const written = await withRegistry(({ registry, sessionID }) =>
      Effect.gen(function* () {
        const catalog = yield* CatalogStore.Service
        yield* catalog.setLayers(ProviderV2.ID.make("local"), [{ id: "local", models: { "tiny-1": {} } } as never])
        return yield* registry.put({ sessionID, kind: "model", value: { providerID: "local", id: "tiny-1" } })
      }),
    )
    expect(written.value).toEqual({ providerID: "local", id: "tiny-1" })
  })

  test("ordinary switchable config clears back to inherit", async () => {
    const cleared = await withRegistry(({ registry, sessionID }) =>
      Effect.gen(function* () {
        const catalog = yield* CatalogStore.Service
        yield* catalog.setLayers(ProviderV2.ID.make("local"), [{ id: "local", models: { "tiny-1": {} } } as never])
        yield* registry.put({ sessionID, kind: "strict", value: { enabled: true } })
        yield* registry.put({ sessionID, kind: "model", value: { providerID: "local", id: "tiny-1" } })
        return {
          strict: yield* registry.remove({ sessionID, kind: "strict" }),
          model: yield* registry.remove({ sessionID, kind: "model" }),
        }
      }),
    )
    expect(cleared).toEqual({ strict: true, model: true })
  })

  test("🔴 agent identity is host-owned and a root owner cannot be removed", async () => {
    const result = await withRegistry(({ registry, sessionID }) =>
      Effect.gen(function* () {
        yield* registry.put({ sessionID, kind: "agent", value: "officer", system: true })
        const write = yield* registry.put({ sessionID, kind: "agent", value: "nova" }).pipe(Effect.flip)
        const remove = yield* registry.remove({ sessionID, kind: "agent" }).pipe(Effect.flip)
        const systemRemove = yield* registry.remove({ sessionID, kind: "agent", system: true }).pipe(Effect.flip)
        return {
          write,
          remove,
          systemRemove,
          current: yield* registry.get({ sessionID, kind: "agent" }),
        }
      }),
    )

    expect(String((result.write as { message?: string }).message)).toMatch(/assigned by the host/)
    expect(String((result.remove as { message?: string }).message)).toMatch(/assigned by the host/)
    expect(String((result.systemRemove as { message?: string }).message)).toMatch(/root session must keep/i)
    expect(result.current?.value).toBe("officer")
  })

  test("🔴 the system-only and one-way rulings hold on the REMOVAL door too", async () => {
    const refusals = await withRegistry(({ registry, sessionID }) =>
      Effect.gen(function* () {
        yield* registry.put({ sessionID, kind: "session_type", value: "interactive", system: true })
        yield* registry.put({ sessionID, kind: "responder", value: "operator" })
        return {
          type: yield* registry.remove({ sessionID, kind: "session_type" }).pipe(Effect.flip),
          responder: yield* registry.remove({ sessionID, kind: "responder" }).pipe(Effect.flip),
        }
      }),
    )
    expect(String((refusals.type as { message?: string }).message)).toMatch(/person driving the chat/)
    expect(String((refusals.responder as { message?: string }).message)).toMatch(/only a person hands it back/)

    const allowed = await withRegistry(({ registry, sessionID }) =>
      Effect.gen(function* () {
        yield* registry.put({ sessionID, kind: "responder", value: "operator" })
        return yield* registry.remove({ sessionID, kind: "responder", system: true })
      }),
    )
    expect(allowed).toBe(true)
  })
})
