export * as CommunitySearch from "./search"

import { randomUUID } from "node:crypto"
import { Context, Effect, Layer, Schema } from "effect"
import { HttpClient, HttpClientRequest } from "effect/unstable/http"
import { CommunityChannels } from "./channels"
import { CommunityContacts } from "./contacts"
import { CommunityPeers } from "./peers"
import { CommunityReach } from "./reach"
import { CommunityWork } from "./work"
import { CommunityTopic } from "./topic"
import { askPeerJson, MAX_ANSWER_BYTES } from "./transport"
import { makeGlobalNode } from "../effect/app-node"
import { httpClient } from "../effect/app-node-platform"
import { InstanceIdentityStore } from "../instance-identity-store"
import { CommunityConsent } from "./consent"
import { Offline } from "../offline"


export const SEEN_TTL_MS = 60_000

export const DEFAULT_TTL = 4

export const FIRST_WAVE = 3

export interface Query {
  readonly id: string
  readonly terms: string
  readonly ttl: number
  readonly origin: string
  readonly nonce: number
}

export const workBytes = (query: Pick<Query, "id" | "terms" | "origin">): string =>
  `${query.id}
${query.terms}
${query.origin}`

export type Verdict =
  | { readonly forward: true; readonly next: Query }
  /** Named reasons, because "did not forward" with no cause is unreadable in a mesh. */
  | { readonly forward: false; readonly reason: "duplicate" | "expired" | "throttled" | "own-query" | "unproven" }

export class Seen {
  private readonly at = new Map<string, number>()

  constructor(
    private readonly ttlMs: number = SEEN_TTL_MS,
    private readonly maxIDs: number = 50_000,
  ) {}

  has(id: string, now: number): boolean {
    const stamp = this.at.get(id)
    if (stamp === undefined) return false
    if (now - stamp > this.ttlMs) {
      this.at.delete(id)
      return false
    }
    return true
  }

  remember(id: string, now: number): void {
    this.at.set(id, now)
    if (this.at.size > this.maxIDs) {
      const oldest = this.at.keys().next()
      if (!oldest.done) this.at.delete(oldest.value)
    }
  }

  prune(now: number): void {
    for (const [id, stamp] of this.at) if (now - stamp > this.ttlMs) this.at.delete(id)
  }

  get size(): number {
    return this.at.size
  }
}

export class Throttle {
  private readonly hits = new Map<string, number[]>()

  constructor(
    private readonly limit: number = 10,
    private readonly windowMs: number = 10_000,
    private readonly maxOrigins: number = 10_000,
  ) {}

  allow(origin: string, now: number): boolean {
    const recent = (this.hits.get(origin) ?? []).filter((stamp) => now - stamp < this.windowMs)
    if (recent.length >= this.limit) {
      this.hits.set(origin, recent)
      return false
    }
    recent.push(now)
    this.hits.set(origin, recent)
    if (this.hits.size > this.maxOrigins) {
      const oldest = this.hits.keys().next()
      if (!oldest.done) this.hits.delete(oldest.value)
    }
    return true
  }

  get size(): number {
    return this.hits.size
  }
}

export const consider = (
  query: Query,
  context: { readonly self: string; readonly seen: Seen; readonly throttle: Throttle; readonly now: number },
): Verdict => {
  if (!CommunityWork.verify(workBytes(query), query.nonce)) return { forward: false, reason: "unproven" }
  if (query.origin === context.self) return { forward: false, reason: "own-query" }
  if (context.seen.has(query.id, context.now)) return { forward: false, reason: "duplicate" }
  context.seen.remember(query.id, context.now)
  if (query.ttl <= 1) return { forward: false, reason: "expired" }
  if (!context.throttle.allow(query.origin, context.now)) return { forward: false, reason: "throttled" }
  return { forward: true, next: { ...query, ttl: Math.min(query.ttl, DEFAULT_TTL) - 1 } }
}

export const widen = (input: {
  readonly results: number
  readonly wanted: number
  readonly asked: number
  readonly available: number
}): number => {
  if (input.results >= input.wanted) return 0
  const remaining = Math.max(0, input.available - input.asked)
  return Math.min(remaining, input.asked === 0 ? FIRST_WAVE : input.asked)
}

export const SEARCH_PATH = "/api/community/search"

const FORWARD_TIMEOUT_MS = 4_000

const FANOUT = 8

export const WANTED = 8

export const MAX_ASKED = 32

export interface Interface {
  readonly search: (terms: string) => Effect.Effect<ReadonlyArray<string>>
  readonly receive: (query: Query) => Effect.Effect<ReadonlyArray<string>>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/CommunitySearch") {}

const Answer = Schema.Struct({ channels: Schema.Array(Schema.String) })

const MAX_CHANNELS_PER_ANSWER = 200

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const offline = yield* Offline.Service
    const speaks = () => CommunityConsent.participates(CommunityConsent.currentGate())
    const channels = yield* CommunityChannels.Service
    const peers = yield* CommunityPeers.Service
    const contacts = yield* CommunityContacts.Service
    const identity = yield* InstanceIdentityStore.Service
    const http = yield* HttpClient.HttpClient

    const seen = new Seen()
    const throttle = new Throttle()

    const matches = Effect.fn("CommunitySearch.matches")(function* (terms: string) {
      const wanted = CommunityTopic.canonical(terms)
      if (wanted === "") return []
      const advertised = yield* channels.listed()
      return advertised.filter((name) => CommunityTopic.canonical(name).includes(wanted))
    })

    const routes = Effect.fn("CommunitySearch.routes")(function* () {
      return (yield* CommunityReach.reachable({ contacts, peers })).map((entry) => entry.route)
    })

    const askPeer = (route: string, query: Query) =>
      askPeerJson({
        http,
        route,
        path: SEARCH_PATH,
        body: query,
        schema: Answer,
        timeoutMs: FORWARD_TIMEOUT_MS,
        ceilingBytes: MAX_ANSWER_BYTES,
      }).pipe(
        Effect.map((answer) => (answer === undefined ? [] : [...answer.channels].slice(0, MAX_CHANNELS_PER_ANSWER))),
      )

    const broadcast = Effect.fn("CommunitySearch.broadcast")(function* (query: Query) {
      const available = yield* routes()
      const found = new Set<string>()
      let asked = 0
      for (;;) {
        if (asked >= MAX_ASKED) break
        const more = widen({ results: found.size, wanted: WANTED, asked, available: available.length })
        if (more === 0) break
        const wave = available.slice(asked, Math.min(asked + more, MAX_ASKED))
        if (wave.length === 0) break
        const answers = yield* Effect.all(
          wave.map((route) => askPeer(route, query)),
          { concurrency: FANOUT },
        )
        for (const names of answers) for (const name of names) found.add(name)
        asked += wave.length
      }
      return [...found]
    })

    return Service.of({
      search: Effect.fn("CommunitySearch.search")(function* (terms: string) {
        if (!speaks()) return []
        const self = (yield* identity.identity()).networkID
        const unproven = { id: randomUUID(), terms, ttl: DEFAULT_TTL, origin: self }
        const nonce = CommunityWork.solve(workBytes(unproven))
        if (nonce === undefined) return []
        const remote = yield* broadcast({ ...unproven, nonce })
        const mine = new Set((yield* channels.channels()).map((entry) => CommunityTopic.canonical(entry.name)))
        return remote.filter((name) => !mine.has(CommunityTopic.canonical(name)))
      }),

      receive: Effect.fn("CommunitySearch.receive")(function* (query: Query) {
        if (!speaks()) return []
        const self = (yield* identity.identity()).networkID
        const verdict = consider(query, { self, seen, throttle, now: Date.now() })
        const local = yield* matches(query.terms)
        if (!verdict.forward) return local
        const onward = yield* broadcast(verdict.next)
        return [...new Set([...local, ...onward])]
      }),
    })
  }),
)

export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [
    Offline.node,
    CommunityChannels.node,
    CommunityContacts.node,
    CommunityPeers.node,
    InstanceIdentityStore.node,
    httpClient,
  ],
})
