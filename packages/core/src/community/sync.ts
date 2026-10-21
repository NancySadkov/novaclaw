export * as CommunitySync from "./sync"

import { randomBytes } from "node:crypto"

import { Context, Effect, Layer, Schema } from "effect"
import { HttpClient, HttpClientRequest } from "effect/unstable/http"
import { CommunityChannels } from "./channels"
import { CommunityContacts } from "./contacts"
import { CommunityDirect } from "./dm"
import { CommunityMessage } from "./message"
import { CommunityObservation } from "./observation"
import { CommunityOffer } from "./offer"
import { CommunityPeers } from "./peers"
import { CommunityReach } from "./reach"
import { CommunityRoute } from "./route"
import { CommunityReconcile } from "./reconcile"
import { CommunitySuccession } from "./succession"
import { CommunityTopic } from "./topic"
import { askPeerJson, MAX_ANSWER_BYTES, MAX_PEER_RESPONSE_BYTES, typedRoutes } from "./transport"
import { makeGlobalNode } from "../effect/app-node"
import { httpClient } from "../effect/app-node-platform"
import { InstanceIdentityStore } from "../instance-identity-store"
import { CommunityAnswer } from "./answer"
import { CommunityConsent } from "./consent"
import { Offline } from "../offline"


export const SYNC_COOLDOWN_MS = 30_000

export const ASK_COOLDOWN_MS = 60_000

const MAX_SYNC_STAMPS = 10_000

export const SYNC_SUMMARY_PATH = "/api/community/sync/summary"
export const SYNC_IDS_PATH = "/api/community/sync/ids"
export const SYNC_MESSAGES_PATH = "/api/community/sync/messages"
export const PEERS_PATH = "/api/community/peers"
export const LISTED_PATH = "/api/community/listed"
export const SUCCESSION_PATH = "/api/community/succession"
export const DM_PATH = "/api/community/dm"

export const ASK_PATH = "/api/community/ask"
export const OFFER_PATH = "/api/community/offer"

export const MAX_PEERS_ASKED = 16

export const MAX_CONTACT_ROUTES = 6

export const MAX_LISTED_PER_ANSWER = 200
export const MAX_PEERS_PER_ANSWER = 128
export const MAX_SUCCESSIONS_PER_ANSWER = 64


export const MAX_MESSAGES_PER_REQUEST = 256

export const BUCKETS_PER_REQUEST = 8

export const SYNC_TOTAL_MS = 20_000

export const ROUTE_COOLDOWN_MS = 60_000

export const MAX_SMALL_RESPONSE_BYTES = 256 * 1024


export interface Result {
  readonly peers: number
  readonly fetched: number
}

export interface Interface {
  readonly sync: (channel: string) => Effect.Effect<Result>
  readonly discover: () => Effect.Effect<{ readonly asked: number; readonly learned: number }>
  readonly identify: (
    address: string,
  ) => Effect.Effect<{ readonly networkID: string; readonly route: string } | undefined>
  readonly learnFrom: (addresses: readonly string[], source?: string) => Effect.Effect<number>
  readonly channelsNearby: () => Effect.Effect<ReadonlyArray<string>>
  readonly sendDirect: (
    to: string,
    body: string,
  ) => Effect.Effect<{ readonly sent: boolean; readonly reason?: string }>
  readonly askPeer: (
    to: string,
    question: string,
  ) => Effect.Effect<{
    readonly answer?: string
    readonly author?: string
    readonly refused?: CommunityAnswer.WireRefusal | "unrecognised"
    readonly reason?: string
  }>
  readonly successions: (
    announce?: CommunitySuccession.Statement,
  ) => Effect.Effect<{ readonly told: number; readonly learned: number }>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/CommunitySync") {}

const AnswerReply = Schema.Struct({
  answer: Schema.optional(Schema.String),
  refused: Schema.optional(Schema.String),
  author: Schema.optional(Schema.String),
  at: Schema.optional(Schema.Number),
  signature: Schema.optional(Schema.String),
  refusalAt: Schema.optional(Schema.Number),
  refusalSignature: Schema.optional(Schema.String),
})

const Summary = Schema.Struct({ buckets: Schema.Array(Schema.String) })
const Ids = Schema.Struct({ ids: Schema.Array(Schema.String) })
const Listed = Schema.Struct({ channels: Schema.Array(Schema.String) })
const OfferAnswer = Schema.Struct({
  offer: Schema.optional(
    Schema.Struct({
      kind: Schema.String,
      endpoint: Schema.String,
      models: Schema.Array(Schema.String),
      price: Schema.String,
      payTo: Schema.String,
      from: Schema.String,
      at: Schema.Number,
      signature: Schema.String,
    }),
  ),
})
export const IDENTITY_PATH = "/api/community/identity"

const Health = Schema.Struct({
  networkID: Schema.String,
  sealingKey: Schema.optional(Schema.String),
  sealingSignature: Schema.optional(Schema.String),
  proof: Schema.optional(Schema.String),
})
const Successions = Schema.Struct({
  statements: Schema.Array(
    Schema.Struct({
      predecessor: Schema.String,
      successor: Schema.String,
      at: Schema.Number,
      signature: Schema.String,
      successorSignature: Schema.String,
    }),
  ),
})

const PeerList = Schema.Struct({
  peers: Schema.Array(Schema.Struct({ networkID: Schema.String, routes: Schema.Array(Schema.String) })),
})
const Messages = Schema.Struct({
  messages: Schema.Array(
    Schema.Struct({
      channel: Schema.String,
      author: Schema.String,
      at: Schema.Number,
      body: Schema.String,
      signature: Schema.String,
      nonce: Schema.Number,
    }),
  ),
})

const Ack = Schema.Struct({
  received: Schema.Boolean,
  by: Schema.optional(Schema.String),
  at: Schema.optional(Schema.Number),
  signature: Schema.optional(Schema.String),
})

const PER_REQUEST_TIMEOUT_MS = 10_000

export const ANSWER_TIMEOUT_MS = 60_000

export const ASK_TOTAL_MS = 75_000

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const offline = yield* Offline.Service
    const identity = yield* InstanceIdentityStore.Service
    const ledger = yield* CommunityObservation.Service
    const speaks = () => CommunityConsent.participates(CommunityConsent.currentGate())
    const lastSynced = new Map<string, number>()
    const lastAsked = new Map<string, number>()
    const contacts = yield* CommunityContacts.Service
    const channels = yield* CommunityChannels.Service
    const peers = yield* CommunityPeers.Service
    const successions = yield* CommunitySuccession.Store
    const direct = yield* CommunityDirect.Service
    const offers = yield* CommunityOffer.Service
    const http = yield* HttpClient.HttpClient

    const ask = <A, I>(
      route: string,
      path: string,
      body: unknown,
      schema: Schema.Codec<A, I>,
      method: "POST" | "GET" = "POST",
      budgetMs: number | undefined = PER_REQUEST_TIMEOUT_MS,
      ceilingBytes: number = MAX_PEER_RESPONSE_BYTES,
    ) =>
      askPeerJson({
        http,
        route,
        path,
        body,
        schema,
        method,
        timeoutMs: budgetMs ?? PER_REQUEST_TIMEOUT_MS,
        ceilingBytes,
      })

    const reachable = Effect.gen(function* () {
      return yield* CommunityReach.reachable({ contacts, peers, limit: MAX_PEERS_ASKED })
    })

    const probeIdentity = Effect.fn("CommunitySync.probeIdentity")(function* (route: string, budgetMs?: number) {
      const challenge = randomBytes(InstanceIdentityStore.CHALLENGE_BYTES).toString("base64url")
      const health = yield* ask(
        route,
        `${IDENTITY_PATH}?challenge=${challenge}`,
        undefined,
        Health,
        "GET",
        budgetMs,
        MAX_SMALL_RESPONSE_BYTES,
      )
      if (health === undefined) return undefined
      if (!InstanceIdentityStore.verifyIdentityProof(health.networkID, challenge, health.proof)) return undefined
      return health
    })

    const failedAt = new Map<string, number>()
    const noteFailure = (route: string) => {
      failedAt.set(route, Date.now())
      if (failedAt.size > MAX_SYNC_STAMPS) {
        const oldest = failedAt.keys().next()
        if (!oldest.done) failedAt.delete(oldest.value)
      }
    }
    const failedRecently = (route: string) => {
      const at = failedAt.get(route)
      return at !== undefined && Date.now() - at < ROUTE_COOLDOWN_MS
    }

    const stampCooldown = (wanted: string) => {
      lastSynced.set(wanted, Date.now())
      if (lastSynced.size > MAX_SYNC_STAMPS) {
        const oldest = lastSynced.keys().next()
        if (!oldest.done) lastSynced.delete(oldest.value)
      }
    }

    const reached = Effect.fn("CommunitySync.reached")(function* (networkID: string, route: string) {
      failedAt.delete(route)
      yield* peers.seen(networkID)
      const known = yield* contacts.get(networkID)
      if (known === undefined) return
      const merged = [route, ...known.routes.filter((entry) => entry !== route)].slice(0, MAX_CONTACT_ROUTES)
      yield* contacts.observe(networkID, merged)
    })

    const dialableRoutes = Effect.fn("CommunitySync.dialableRoutes")(function* (to: string) {
      return yield* CommunityReach.routesFor({ contacts, peers, to })
    })
    return Service.of({
      sendDirect: Effect.fn("CommunitySync.sendDirect")(function* (to: string, body: string) {
        if (!speaks()) return { sent: false, reason: "offline" }

        const addresses = yield* dialableRoutes(to)
        if (addresses.length === 0) return { sent: false, reason: "no-route" }

        const me = (yield* identity.identity()).networkID
        let lastRejection: string | undefined
        for (const address of addresses) {
          const health = yield* probeIdentity(address)
          if (health === undefined || health.networkID !== to) continue
          if (health.sealingKey === undefined || health.sealingSignature === undefined) continue

          const composed = yield* direct.compose({
            to,
            sealingKey: health.sealingKey,
            sealingSignature: health.sealingSignature,
            body,
          })
          if ("rejected" in composed) {
            lastRejection = composed.rejected
            continue
          }

          const ack = yield* ask(address, DM_PATH, composed.message, Ack, "POST", undefined, MAX_SMALL_RESPONSE_BYTES)
          const delivered =
            ack !== undefined &&
            ack.signature !== undefined &&
            CommunityDirect.verifyDelivery(
              {
                recipient: ack.by ?? "",
                sender: me,
                message: CommunityDirect.messageID(composed.message),
                at: ack.at ?? 0,
                signature: ack.signature,
              },
              { recipient: to, sender: me, message: CommunityDirect.messageID(composed.message) },
            )
          if (delivered) {
            yield* reached(to, address)
            return { sent: true }
          }
        }
        return { sent: false, reason: lastRejection ?? "unreachable" }
      }),

      askPeer: Effect.fn("CommunitySync.askPeer")(function* (to: string, question: string) {
        if (!speaks()) return { reason: "offline" }

        const addresses = yield* dialableRoutes(to)
        if (addresses.length === 0) return { reason: "no-route" }

        const repeat = `${to}::${question.trim()}`
        const now = Date.now()
        const asked = lastAsked.get(repeat)
        if (asked !== undefined && now - asked < ASK_COOLDOWN_MS) return { reason: "too-soon" }

        const self = yield* identity.identity()
        const at = Date.now()
        const signature = yield* identity.sign(
          CommunityAnswer.askBytes({ to, asker: self.networkID, question, at }),
        )
        const payload = { to, asker: self.networkID, question, at, signature: signature.toString("base64url") }

        const deadline = Date.now() + ASK_TOTAL_MS
        for (const address of addresses) {
          const remaining = deadline - Date.now()
          if (remaining <= 0) break

          const health = yield* probeIdentity(address, Math.min(remaining, PER_REQUEST_TIMEOUT_MS))
          if (health === undefined || health.networkID !== to) continue

          lastAsked.set(repeat, now)
          if (lastAsked.size > MAX_SYNC_STAMPS) {
            const oldest = lastAsked.keys().next()
            if (!oldest.done) lastAsked.delete(oldest.value)
          }

          const reply = yield* ask(
            address,
            ASK_PATH,
            payload,
            AnswerReply,
            "POST",
            Math.max(1, Math.min(deadline - Date.now(), ANSWER_TIMEOUT_MS)),
            MAX_ANSWER_BYTES,
          )
          if (reply === undefined) continue
          yield* reached(to, address)

          const dealing = (outcome: string) =>
            ledger.recordFirstHand({ subject: to, at: Date.now(), context: "asked", outcome })

          if (reply.refused !== undefined) {
            const proven =
              reply.refusalSignature !== undefined &&
              CommunityAnswer.verifyRefusal(
                {
                  author: to,
                  asker: self.networkID,
                  request: payload.signature,
                  reason: reply.refused,
                  at: reply.refusalAt ?? 0,
                  signature: reply.refusalSignature,
                },
                { author: to, asker: self.networkID, request: payload.signature },
              )
            if (proven) yield* dealing(CommunityObservation.Outcome.REFUSED)
            return { refused: CommunityAnswer.asWireRefusal(reply.refused) ?? "unrecognised" }
          }
          if (reply.answer === undefined) {
            yield* dealing(CommunityObservation.Outcome.NO_ANSWER)
            return { reason: "no-answer" }
          }

          const signed = {
            author: reply.author ?? "",
            asker: self.networkID,
            question,
            answer: reply.answer,
            at: reply.at ?? 0,
            signature: reply.signature ?? "",
          }
          if (!CommunityAnswer.verify(signed)) {
            yield* dealing(CommunityObservation.Outcome.UNSIGNED)
            return { reason: "bad-signature" }
          }
          if (signed.author !== to) {
            yield* dealing(CommunityObservation.Outcome.MISATTRIBUTED)
            return { reason: "wrong-author" }
          }

          yield* dealing(CommunityObservation.Outcome.ANSWERED)
          return { answer: reply.answer, author: signed.author }
        }
        return { reason: "unreachable" }
      }),

      successions: Effect.fn("CommunitySync.successions")(function* (announce) {
        if (!speaks()) return { told: 0, learned: 0 }
        let told = 0
        let learned = 0
        for (const peer of yield* reachable) {
          if (announce !== undefined) {
            const ack = yield* ask(peer.route, SUCCESSION_PATH, announce, Ack, "POST", undefined, MAX_SMALL_RESPONSE_BYTES)
            if (ack !== undefined) told++
          }
          const theirs = yield* ask(peer.route, SUCCESSION_PATH, undefined, Successions, "GET", undefined, MAX_SMALL_RESPONSE_BYTES)
          if (theirs === undefined) continue
          yield* reached(peer.networkID, peer.route)
          const claimed = [...theirs.statements].slice(0, MAX_SUCCESSIONS_PER_ANSWER)
          for (const statement of claimed) if (yield* successions.remember(statement)) learned++
          yield* contacts.followAll(claimed)
        }
        return { told, learned }
      }),

      channelsNearby: Effect.fn("CommunitySync.channelsNearby")(function* () {
        if (!speaks()) return []
        const joined = (yield* channels.channels()).map((entry) => CommunityTopic.canonical(entry.name))
        const seen = new Map<string, string>()
        for (const peer of yield* reachable) {
          const answer = yield* ask(peer.route, LISTED_PATH, undefined, Listed, "GET", undefined, MAX_SMALL_RESPONSE_BYTES)
          if (answer === undefined) continue
          yield* reached(peer.networkID, peer.route)
          for (const name of [...answer.channels].slice(0, MAX_LISTED_PER_ANSWER)) {
            const key = CommunityTopic.canonical(name)
            if (joined.includes(key) || seen.has(key)) continue
            seen.set(key, name)
          }
        }
        return [...seen.values()]
      }),

      identify: Effect.fn("CommunitySync.identify")(function* (address: string) {
        if (!speaks()) return undefined
        for (const route of typedRoutes(address)) {
          const health = yield* probeIdentity(route)
          if (health !== undefined) return { networkID: health.networkID, route }
        }
        return undefined
      }),

      learnFrom: Effect.fn("CommunitySync.learnFrom")(function* (addresses, source = "lan") {
        if (!speaks()) return 0
        let learned = 0
        for (const address of addresses) {
          for (const route of typedRoutes(address).filter(
            (candidate) => CommunityRoute.dialable(candidate, { hearsay: CommunityRoute.isHearsay(source) }) !== undefined,
          )) {
            const health = yield* probeIdentity(route)
            if (health === undefined) continue
            if (yield* peers.learn(health.networkID, [route], source)) learned++
            break
          }
        }
        return learned
      }),

      discover: Effect.fn("CommunitySync.discover")(function* () {
        if (!speaks()) return { asked: 0, learned: 0 }
        let asked = 0
        let learned = 0
        for (const peer of yield* reachable) {
          const answer = yield* ask(peer.route, PEERS_PATH, undefined, PeerList, "GET", undefined, MAX_SMALL_RESPONSE_BYTES)
          if (answer === undefined) continue
          asked++
          yield* reached(peer.networkID, peer.route)
          const advertised = yield* ask(peer.route, OFFER_PATH, undefined, OfferAnswer, "GET", undefined, MAX_SMALL_RESPONSE_BYTES)
          if (advertised?.offer !== undefined) {
            yield* offers.learn(advertised.offer as CommunityOffer.Signed)
          }

          for (const named of [...answer.peers].slice(0, MAX_PEERS_PER_ANSWER)) {
            if (yield* peers.learn(named.networkID, [...named.routes], "px", peer.networkID)) learned++
          }
        }
        return { asked, learned }
      }),

      sync: Effect.fn("CommunitySync.sync")(function* (channel: string) {
        if (!speaks()) return { peers: 0, fetched: 0 }

        const wanted = CommunityTopic.canonical(channel)

        const now = Date.now()
        const last = lastSynced.get(wanted)
        if (last !== undefined && now - last < SYNC_COOLDOWN_MS) return { peers: 0, fetched: 0 }

        const joined = yield* channels.channels()
        if (!joined.some((entry) => CommunityTopic.canonical(entry.name) === wanted))
          return { peers: 0, fetched: 0 }

        const dialable = yield* reachable
        if (dialable.length === 0) return { peers: 0, fetched: 0 }

        const topic = CommunityTopic.topicOf(channel)
        let answered = 0
        let fetched = 0
        const deadline = now + SYNC_TOTAL_MS

        for (const { networkID, route } of dialable) {
          if (Date.now() >= deadline) break
          if (failedRecently(route)) continue
          const mine = yield* channels.ids(channel)
          const theirs = yield* ask(route, SYNC_SUMMARY_PATH, { topic }, Summary, "POST", undefined, MAX_SMALL_RESPONSE_BYTES)
          if (theirs === undefined) {
            noteFailure(route)
            continue
          }
          answered++
          yield* reached(networkID, route)

          const disagree = CommunityReconcile.differing(
            CommunityReconcile.summarize(mine),
            [...theirs.buckets],
          )
          if (disagree.length === 0) continue

          const offeredIds: string[] = []
          for (let index = 0; index < disagree.length; index += BUCKETS_PER_REQUEST) {
            const chunk = disagree.slice(index, index + BUCKETS_PER_REQUEST)
            const answered = yield* ask(route, SYNC_IDS_PATH, { topic, buckets: chunk }, Ids, "POST", undefined, MAX_SMALL_RESPONSE_BYTES)
            if (answered === undefined) break
            offeredIds.push(...answered.ids.slice(0, CommunityReconcile.MAX_IDS_PER_ANSWER))
            if (offeredIds.length >= CommunityChannels.RETAIN_PER_CHANNEL) break
          }
          if (offeredIds.length === 0) continue
          const offered = { ids: offeredIds }

          const wanted = CommunityReconcile.missing([...offered.ids], mine).slice(
            0,
            CommunityChannels.RETAIN_PER_CHANNEL,
          )
          for (let index = 0; index < wanted.length; index += MAX_MESSAGES_PER_REQUEST) {
            const batch = wanted.slice(index, index + MAX_MESSAGES_PER_REQUEST)
            const carried = yield* ask(route, SYNC_MESSAGES_PATH, { topic, ids: batch }, Messages)
            if (carried === undefined) break
            for (const message of [...carried.messages].slice(0, MAX_MESSAGES_PER_REQUEST)) {
              const result = yield* channels.deliver(topic, message as CommunityMessage.Proven)
              if ("stored" in result) fetched++
            }
          }
        }

        if (answered > 0) stampCooldown(wanted)
        return { peers: answered, fetched }
      }),
    })
  }),
)

export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [
    Offline.node,
    CommunityContacts.node,
    CommunityChannels.node,
    CommunityPeers.node,
    CommunitySuccession.node,
    CommunityDirect.node,
    CommunityOffer.node,
    CommunityObservation.node,
    InstanceIdentityStore.node,
    httpClient,
  ],
})
