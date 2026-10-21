export * as WebGovernor from "./governor"


import { Effect, Layer, Context, Duration, Semaphore } from "effect"
import { eq } from "drizzle-orm"
import { Database } from "../database/database"
import { makeGlobalNode } from "../effect/app-node"
import { SettingsConfigStore } from "../settings-config-store"
import { WebFetchPace } from "./fetch-pace"
import { WebHostBudgetTable } from "./budget.sql"

export class WebBudgetError extends Error {
  readonly _tag = "WebBudgetError"
}

export interface Interface {
  readonly guard: <A, E, R>(input: {
    readonly url: string
    readonly sessionID?: string
    readonly loopReason?: (seenCount: number) => string
    readonly fetch: Effect.Effect<A, E, R>
  }) => Effect.Effect<A, E | WebBudgetError, R>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/WebGovernor") {}

interface Deps {
  readonly db: Database.Interface["db"]
  readonly limits: () => Effect.Effect<WebFetchPace.Limits & { perHostConcurrency?: number; sameUrlLimit?: number }>
  readonly now: () => Effect.Effect<number>
  readonly sleep: (ms: number) => Effect.Effect<void>
  readonly random: () => number
}

interface HostLane {
  readonly budget: Semaphore.Semaphore
  readonly inflight: Semaphore.Semaphore
  active: number
  lastUsed: number
}

export const MAX_SEEN_URLS = 10_000
export const MAX_HOST_LANES = 10_000

export function evictOldestIdle<T extends { active: number; lastUsed: number }>(
  lanes: Map<string, T>,
  capacity: number,
): string | undefined {
  if (lanes.size < capacity) return undefined
  let oldest: string | undefined
  let oldestUse = Number.POSITIVE_INFINITY
  for (const [host, lane] of lanes) {
    if (lane.active !== 0 || lane.lastUsed >= oldestUse) continue
    oldest = host
    oldestUse = lane.lastUsed
  }
  if (oldest !== undefined) lanes.delete(oldest)
  return oldest
}

export const make = (deps: Deps): Interface => {
  const lanes = new Map<string, HostLane>()
  const seen = new Map<string, number>()
  let laneClock = 0

  const laneFor = (host: string, permits: number): HostLane => {
    const existing = lanes.get(host)
    if (existing) {
      existing.lastUsed = ++laneClock
      return existing
    }
    evictOldestIdle(lanes, MAX_HOST_LANES)
    const created: HostLane = {
      budget: Semaphore.makeUnsafe(1),
      inflight: Semaphore.makeUnsafe(Math.max(1, permits)),
      active: 0,
      lastUsed: ++laneClock,
    }
    lanes.set(host, created)
    return created
  }

  const charge = (lane: HostLane, host: string, limits: WebFetchPace.Limits) =>
    lane.budget.withPermits(1)(
      Effect.gen(function* () {
        const row = yield* deps.db
          .select()
          .from(WebHostBudgetTable)
          .where(eq(WebHostBudgetTable.host, host))
          .get()
          .pipe(Effect.orDie)
        const state = row
          ? { day: row.day, count: row.count, tokens: row.tokens, updatedAt: row.updated_at }
          : undefined
        const now = yield* deps.now()
        const decision = WebFetchPace.decide(state, now, limits)
        if (decision.kind === "deny") return decision

        yield* deps.db
          .insert(WebHostBudgetTable)
          .values({
            host,
            day: decision.state.day,
            count: decision.state.count,
            tokens: decision.state.tokens,
            updated_at: decision.state.updatedAt,
          })
          .onConflictDoUpdate({
            target: WebHostBudgetTable.host,
            set: {
              day: decision.state.day,
              count: decision.state.count,
              tokens: decision.state.tokens,
              updated_at: decision.state.updatedAt,
            },
          })
          .run()
          .pipe(Effect.orDie)
        return decision
      }),
    )

  const guard: Interface["guard"] = (input) =>
    Effect.gen(function* () {
      let host = ""
      try {
        host = WebFetchPace.hostOf(input.url)
      } catch {
        host = ""
      }
      if (host === "") return yield* input.fetch

      const limits = yield* deps.limits()

      const key = `${input.sessionID ?? "-"}::${input.url}`
      const count = seen.get(key) ?? 0
      if (WebFetchPace.isLoop(count, limits.sameUrlLimit && limits.sameUrlLimit > 0 ? limits.sameUrlLimit : undefined))
        return yield* Effect.fail(
          new WebBudgetError(input.loopReason?.(count) ?? WebFetchPace.loopReason(input.url, count)),
        )
      if (!seen.has(key) && seen.size >= MAX_SEEN_URLS) {
        const oldest = seen.keys().next().value
        if (oldest !== undefined) seen.delete(oldest)
      }
      seen.set(key, count + 1)

      const lane = laneFor(host, limits.perHostConcurrency ?? 1)
      lane.active++

      return yield* Effect.gen(function* () {
        const decision = yield* charge(lane, host, limits)
        if (decision.kind === "deny") return yield* Effect.fail(new WebBudgetError(decision.reason))

        const wait = WebFetchPace.jitter(decision.waitMs, deps.random)
        if (wait > 0) yield* deps.sleep(wait)

        return yield* lane.inflight.withPermits(1)(input.fetch)
      }).pipe(Effect.ensuring(Effect.sync(() => void lane.active--)))
    })

  return { guard }
}

export interface ResolvedLimits extends WebFetchPace.Limits {
  readonly perHostConcurrency?: number
  readonly sameUrlLimit?: number
}

export const readLimits = (raw: unknown): ResolvedLimits => {
  const throttle = ((raw ?? {}) as { throttle?: Record<string, unknown> }).throttle
  if (!throttle) return {}
  const num = (key: string): number | undefined => {
    const value = throttle[key]
    return typeof value === "number" && Number.isFinite(value) ? value : undefined
  }
  return {
    ...(num("hostIntervalMs") !== undefined ? { intervalMs: num("hostIntervalMs")! } : {}),
    ...(num("burst") !== undefined ? { burst: num("burst")! } : {}),
    ...(num("dailyPerHost") !== undefined ? { dailyLimit: num("dailyPerHost")! } : {}),
    ...(num("perHostConcurrency") !== undefined ? { perHostConcurrency: num("perHostConcurrency")! } : {}),
    ...(num("sameUrlLimit") !== undefined ? { sameUrlLimit: num("sameUrlLimit")! } : {}),
  }
}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const settings = yield* SettingsConfigStore.Service
    return Service.of(
      make({
        db,
        limits: () =>
          Effect.gen(function* () {
            const all = yield* settings.all().pipe(Effect.orElseSucceed(() => ({}) as Record<string, unknown>))
            return readLimits(all["web_search"])
          }),
        now: () => Effect.clockWith((clock) => clock.currentTimeMillis),
        sleep: (ms) => Effect.sleep(Duration.millis(ms)),
        random: () => Math.random(),
      }),
    )
  }),
)

export const node = makeGlobalNode({ service: Service, layer, deps: [Database.node, SettingsConfigStore.node] })
