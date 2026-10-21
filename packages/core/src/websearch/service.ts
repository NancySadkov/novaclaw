export * as WebSearch from "./service"

import { Context, Effect, Layer } from "effect"
import { makeGlobalNode } from "../effect/app-node"
import { Offline } from "../offline"
import { SettingsConfigStore } from "../settings-config-store"
import { WebGovernor } from "../web/governor"
import { WebSearchEngine } from "./engine"
import { CalloutPolicy } from "../callout-policy"


export interface SearchOutcome {
  readonly ok: boolean
  readonly results: readonly WebSearchEngine.Result[]
  readonly reason?: string
  readonly degraded?: readonly string[]
}

export interface Interface {
  readonly search: (
    query: string,
    options?: {
      readonly limit?: number
      readonly sessionID?: string
    },
  ) => Effect.Effect<SearchOutcome>
  readonly describe: () => Effect.Effect<{
    readonly mode: "airgapped" | "searxng" | "builtin"
    readonly detail: string
  }>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/WebSearch") {}

const DEFAULT_LIMIT = 8
const DEFAULT_TIMEOUT_MS = 8_000

export const loopReason = (query: string, seenCount: number): string =>
  `Refusing to search for "${query}" again — that exact query has already run ${seenCount} times in this ` +
  `session, which is a loop rather than research. Its results are already in the transcript: re-read those, ` +
  `search DIFFERENT words, or open one of the pages you already found with webfetch.`

export interface Settings {
  readonly searxngUrl?: string
  readonly disabledEngines?: readonly string[]
  readonly timeoutMs?: number
}

export const readSettings = (raw: unknown): Settings => {
  const value = (raw ?? {}) as Record<string, unknown>
  const url = typeof value["searxngUrl"] === "string" ? value["searxngUrl"].trim() : ""
  const disabled = Array.isArray(value["disabledEngines"])
    ? value["disabledEngines"].filter((entry): entry is string => typeof entry === "string")
    : undefined
  const timeout =
    typeof value["timeoutMs"] === "number" && Number.isFinite(value["timeoutMs"]) ? value["timeoutMs"] : undefined
  return {
    ...(url.length === 0 ? {} : { searxngUrl: url }),
    ...(disabled === undefined ? {} : { disabledEngines: disabled }),
    ...(timeout === undefined ? {} : { timeoutMs: timeout }),
  }
}

export const resolveEngines = (
  fetchImpl: WebSearchEngine.FetchLike,
  settings: Settings,
): readonly WebSearchEngine.Engine[] => {
  if (settings.searxngUrl !== undefined) return [WebSearchEngine.searxng(fetchImpl, settings.searxngUrl)]
  const disabled = new Set(settings.disabledEngines ?? [])
  return [WebSearchEngine.duckduckgo(fetchImpl), WebSearchEngine.wikipedia(fetchImpl)].filter(
    (engine) => !disabled.has(engine.id),
  )
}

export const layerWith = (fetchImpl: WebSearchEngine.FetchLike) =>
  Layer.effect(
    Service,
    Effect.gen(function* () {
      const offline = yield* Offline.Service
      const settingsStore = yield* SettingsConfigStore.Service
      const governor = yield* WebGovernor.Service

      const gateFor =
        (query: string, sessionID?: string): WebSearchEngine.Gate =>
        (url, request) =>
          governor
            .guard({
              url,
              ...(sessionID === undefined ? {} : { sessionID }),
              loopReason: (seenCount) => loopReason(query, seenCount),
              fetch: request,
            })
            .pipe(
              Effect.mapError((error) =>
                error instanceof WebGovernor.WebBudgetError
                  ? new WebSearchEngine.SearchError({ reason: error.message })
                  : error,
              ),
            )

      const currentSettings = Effect.gen(function* () {
        const all = yield* settingsStore.all().pipe(Effect.orElseSucceed(() => ({}) as Record<string, unknown>))
        return readSettings(all["web_search"])
      })

      const describe = () =>
        Effect.gen(function* () {
          if (offline.policy.enabled)
            return { mode: "airgapped" as const, detail: "Web search is off while NovaClaw is offline or airgapped." }
          const settings = yield* currentSettings
          if (settings.searxngUrl !== undefined)
            return { mode: "searxng" as const, detail: `Your own SearXNG at ${settings.searxngUrl}.` }
          const engines = resolveEngines(fetchImpl, settings).map((engine) => engine.name)
          return {
            mode: "builtin" as const,
            detail: `Built-in search (${engines.join(", ") || "no engines enabled"}).`,
          }
        })

      const search: Interface["search"] = (query, options) =>
        Effect.gen(function* () {
          const trimmed = query.trim()
          if (trimmed.length === 0)
            return { ok: false, results: [], reason: "Give me something to search for." } satisfies SearchOutcome
          if (offline.policy.enabled)
            return {
              ok: false,
              results: [],
              reason:
                "Web search is off because NovaClaw is in offline/airgap mode — nothing leaves this machine. Turn offline mode off to search.",
            } satisfies SearchOutcome
          const settings = yield* currentSettings
          const engines = resolveEngines(fetchImpl, settings)
          if (engines.length === 0)
            return {
              ok: false,
              results: [],
              reason: "Every search engine is disabled in settings.",
            } satisfies SearchOutcome
          const limit = Math.max(1, Math.min(25, Math.floor(options?.limit ?? DEFAULT_LIMIT)))
          const policy = CalloutPolicy.websearch(settings.timeoutMs ?? DEFAULT_TIMEOUT_MS, engines.length)
          const searchOptions = {
            limit,
            timeoutMs: policy.timeoutMs,
            gate: gateFor(trimmed, options?.sessionID),
          }

          const settled = yield* Effect.all(
            engines.map((engine) =>
              engine.search(trimmed, searchOptions).pipe(
                Effect.map((results) => ({ engine, results, failure: undefined as string | undefined })),
                Effect.catch((error) =>
                  Effect.succeed({ engine, results: [] as readonly WebSearchEngine.Result[], failure: error.reason }),
                ),
              ),
            ),
            { concurrency: policy.maxConcurrency },
          )

          const worked = settled.filter((entry) => entry.failure === undefined)
          const failed = settled.filter((entry) => entry.failure !== undefined)
          const merged = WebSearchEngine.mergeResults(
            worked.map((entry) => entry.results),
            limit,
          )
          if (merged.length === 0) {
            if (failed.length === settled.length)
              return {
                ok: false,
                results: [],
                reason: `No search engine answered (${failed.map((entry) => `${entry.engine.name}: ${entry.failure}`).join("; ")}). Free engines throttle; try again shortly, or set your own SearXNG in settings.`,
              } satisfies SearchOutcome
            return { ok: true, results: [], reason: "No results found for that query." } satisfies SearchOutcome
          }
          return {
            ok: true,
            results: merged,
            ...(failed.length === 0 ? {} : { degraded: failed.map((entry) => entry.engine.name) }),
          } satisfies SearchOutcome
        })

      return Service.of({ search, describe })
    }),
  )

export const layer = layerWith((url, init) => fetch(url, init))

export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [Offline.node, SettingsConfigStore.node, WebGovernor.node],
})
