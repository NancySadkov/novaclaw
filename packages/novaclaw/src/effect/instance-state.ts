import { Cause, Effect, Exit, ScopedCache, Scope } from "effect"
import type { InstanceContext } from "@/project/instance-context"
import type { WorkspaceV2 } from "@novaclaw/core/workspace"
import { InstanceRef, WorkspaceRef } from "./instance-ref"
import { registerDisposer } from "./instance-registry"
import { WorkspaceContext } from "@/control-plane/workspace-context"

export const TypeId = "~novaclaw/InstanceState"

export interface BuiltUnder {
  readonly instance: InstanceContext
  readonly workspace: WorkspaceV2.ID | undefined
}

export interface State<A, E = never, R = never> {
  readonly [TypeId]: typeof TypeId
  readonly cache: ScopedCache.ScopedCache<string, A, E, R>
  readonly built: Map<string, BuiltUnder>
}

export type InstanceState<A, E = never, R = never> = State<A, E, R>

export interface Rematerializable<A, E = never, R = never> extends State<A, E, R> {
  readonly rematerializable: true
}

export const context = Effect.gen(function* () {
  const ctx = yield* InstanceRef
  if (!ctx) return yield* Effect.die(new Error("InstanceRef not provided"))
  return ctx
})

export const workspaceID = Effect.gen(function* () {
  return (yield* WorkspaceRef) ?? WorkspaceContext.workspaceID
})

export const directory = Effect.map(context, (ctx) => ctx.directory)

const makeWith = <A, E = never, R = never>(
  init: (ctx: InstanceContext) => Effect.Effect<A, E, R | Scope.Scope>,
): Effect.Effect<InstanceState<A, E, Exclude<R, Scope.Scope>>, never, R | Scope.Scope> =>
  Effect.gen(function* () {
    const built = new Map<string, BuiltUnder>()
    const cache = yield* ScopedCache.make<string, A, E, R>({
      capacity: Number.POSITIVE_INFINITY,
      lookup: () =>
        Effect.gen(function* () {
          const ctx = yield* context
          built.set(ctx.directory, { instance: ctx, workspace: yield* WorkspaceRef })
          return yield* init(ctx)
        }),
    })

    const off = registerDisposer("instance cache", async (directory) => {
      await Effect.runPromise(ScopedCache.invalidate(cache, directory))
      built.delete(directory)
    })
    yield* Effect.addFinalizer(() => Effect.sync(off))

    return {
      [TypeId]: TypeId,
      cache,
      built,
    }
  })

export const make = makeWith

export const makeRematerializable = <A, E = never, R = never>(
  init: (ctx: InstanceContext) => Effect.Effect<A, E, R | Scope.Scope>,
): Effect.Effect<Rematerializable<A, E, Exclude<R, Scope.Scope>>, never, R | Scope.Scope> =>
  Effect.map(makeWith(init), (state) => ({ ...state, rematerializable: true as const }))

export const get = <A, E, R>(self: InstanceState<A, E, R>) =>
  Effect.gen(function* () {
    return yield* ScopedCache.get(self.cache, yield* directory)
  })

export const use = <A, E, R, B>(self: InstanceState<A, E, R>, select: (value: A) => B) => Effect.map(get(self), select)

export const useEffect = <A, E, R, B, E2, R2>(
  self: InstanceState<A, E, R>,
  select: (value: A) => Effect.Effect<B, E2, R2>,
) => Effect.flatMap(get(self), select)

export const has = <A, E, R>(self: InstanceState<A, E, R>) =>
  Effect.gen(function* () {
    return yield* ScopedCache.has(self.cache, yield* directory)
  })

export const invalidate = <A, E, R>(self: InstanceState<A, E, R>) =>
  Effect.gen(function* () {
    return yield* ScopedCache.invalidate(self.cache, yield* directory)
  })

const attachRefs = <A, E, R>(effect: Effect.Effect<A, E, R>, refs: BuiltUnder): Effect.Effect<A, E, R> =>
  effect.pipe(Effect.provideService(InstanceRef, refs.instance), Effect.provideService(WorkspaceRef, refs.workspace))

export const rematerializeAll = <A, E, R>(self: Rematerializable<A, E, R>): Effect.Effect<void, E, R> =>
  Effect.gen(function* () {
    const entries = yield* ScopedCache.entries(self.cache)
    const failures: Cause.Cause<E>[] = []
    yield* Effect.forEach(
      entries,
      ([key, previous]) => {
        const refs = self.built.get(key)
        if (!refs) return Effect.void
        return attachRefs(ScopedCache.refresh(self.cache, key), refs).pipe(
          Effect.exit,
          Effect.flatMap((exit) =>
            Exit.isSuccess(exit)
              ? Effect.void
              :
                ScopedCache.set(self.cache, key, previous).pipe(
                  Effect.andThen(
                    Effect.sync(() => {
                      failures.push(exit.cause)
                    }),
                  ),
                ),
          ),
        )
      },
      { discard: true, concurrency: "unbounded" },
    )
    if (failures.length === 0) return
    let cause = failures[0]
    for (let index = 1; index < failures.length; index++) cause = Cause.combine(cause, failures[index])
    return yield* Effect.failCause(cause)
  })

export const forEachCached = <A, E, R, X, E2, R2>(
  self: InstanceState<A, E, R>,
  f: (value: A, ctx: InstanceContext) => Effect.Effect<X, E2, R2>,
): Effect.Effect<void, E2, R2> =>
  Effect.gen(function* () {
    const entries = yield* ScopedCache.entries(self.cache)
    yield* Effect.forEach(
      entries,
      ([key, value]) => {
        const refs = self.built.get(key)
        if (!refs) return Effect.void
        return attachRefs(f(value, refs.instance), refs).pipe(Effect.asVoid)
      },
      { discard: true, concurrency: "unbounded" },
    )
  })

export * as InstanceState from "./instance-state"
