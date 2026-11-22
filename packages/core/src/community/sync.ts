export * as CommunitySync from "./sync"

import { randomBytes } from "node:crypto"

import { Context, Effect, Layer, Schema } from "effect"
import { HttpClient } from "effect/unstable/http"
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
import { askPeerAnswer, askPeerJson, MAX_ANSWER_BYTES, MAX_PEER_RESPONSE_BYTES, typedRoutes } from "./transport"
import { makeGlobalNode } from "../effect/app-node"
import { httpClient } from "../effect/app-node-platform"
import { InstanceIdentityStore } from "../instance-identity-store"
import { CommunityAnswer } from "./answer"
import { CommunityAnnouncement } from "./announcement"
import { CommunityAgentInbox } from "./agent-inbox"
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
export const ANNOUNCEMENTS_PATH = "/api/community/announcements"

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

export type SendFailure =
  | "offline"
  | "no-route"
  | "unreachable"
  | "not-joined"
  | "busy"
  | "wrong-identity"
  | "no-sealing-key"
  | "refused"
  | CommunityDirect.Rejection

export interface Sent {
  readonly sent: boolean
  readonly reason?: SendFailure
  readonly detail?: string
  readonly agent?: string
}

export interface Verified {
  readonly verified: boolean
  readonly route?: string
  readonly name?: string
  readonly reason?: "offline" | "no-route" | "unreachable" | "not-joined" | "busy" | "wrong-identity"
}

export interface Interface {
  readonly sync: (channel: string) => Effect.Effect<Result>
  readonly discover: () => Effect.Effect<{ readonly asked: number; readonly learned: number }>
  readonly identify: (
    address: string,
  ) => Effect.Effect<{ readonly networkID: string; readonly route: string; readonly name: string } | undefined>
  readonly learnFrom: (addresses: readonly string[], source?: string) => Effect.Effect<number>
  readonly channelsNearby: () => Effect.Effect<ReadonlyArray<string>>
  readonly sendDirect: (
    to: string,
    body: string,
    options?: { readonly kind?: CommunityDirect.Kind },
  ) => Effect.Effect<Sent>
  readonly verifyPeer: (networkID: string) => Effect.Effect<Verified>
  readonly spreadAnnouncement: (
    announcement: CommunityAnnouncement.Signed,
    except?: string,
  ) => Effect.Effect<number>
  readonly exchangeAnnouncements: () => Effect.Effect<{ readonly learned: number; readonly gave: number }>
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
  name: Schema.optional(Schema.String),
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

const AnnouncementList = Schema.Struct({
  announcements: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      at: Schema.Number,
      title: Schema.String,
      body: Schema.String,
      signature: Schema.String,
    }),
  ),
})

const Ack = Schema.Struct({
  received: Schema.Boolean,
  refused: Schema.optional(Schema.String),
  agent: Schema.optional(Schema.String),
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
    const announcements = yield* CommunityAnnouncement.Service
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

    const exchangeWith = Effect.fn("CommunitySync.exchangeWith")(function* <Wire, Answer, AnswerWire, Theirs>(options: {
      readonly route: string
      readonly path: string
      readonly schema: Schema.Codec<Answer, AnswerWire>
      readonly items: (answer: Answer) => ReadonlyArray<Theirs>
      readonly take: (theirs: Theirs) => Effect.Effect<{ readonly key: string; readonly learned: boolean }>
      readonly held: ReadonlyArray<Wire>
      readonly keyOf: (held: Wire) => string
    }) {
      const answer = yield* ask(options.route, options.path, undefined, options.schema, "GET", undefined, MAX_SMALL_RESPONSE_BYTES)
      if (answer === undefined) return undefined
      const theirKeys = new Set<string>()
      let learned = 0
      for (const item of options.items(answer)) {
        const taken = yield* options.take(item)
        theirKeys.add(taken.key)
        if (taken.learned) learned++
      }
      let gave = 0
      for (const held of options.held) {
        if (theirKeys.has(options.keyOf(held))) continue
        const ack = yield* ask(options.route, options.path, held, Ack, "POST", undefined, MAX_SMALL_RESPONSE_BYTES)
        if (ack?.received === true) gave++
      }
      return { learned, gave }
    })

    type ProbeFailure = "unreachable" | "not-joined" | "busy" | "wrong-identity"
    type Proven = typeof Health.Type & { readonly name: string }

    const probeDetailed = Effect.fn("CommunitySync.probeDetailed")(function* (route: string, budgetMs?: number) {
      const challenge = randomBytes(InstanceIdentityStore.CHALLENGE_BYTES).toString("base64url")
      const answer = yield* askPeerAnswer({
        http,
        route,
        path: `${IDENTITY_PATH}?challenge=${challenge}`,
        schema: Health,
        method: "GET",
        timeoutMs: budgetMs ?? PER_REQUEST_TIMEOUT_MS,
        ceilingBytes: MAX_SMALL_RESPONSE_BYTES,
      })
      if (answer.kind === "unreachable") return { ok: false as const, failure: "unreachable" as ProbeFailure }
      if (answer.kind === "refused")
        return { ok: false as const, failure: (answer.status === 429 ? "busy" : "not-joined") as ProbeFailure }
      const name = answer.value.name ?? ""
      if (!InstanceIdentityStore.verifyIdentityProof(answer.value.networkID, challenge, answer.value.proof, name))
        return { ok: false as const, failure: "wrong-identity" as ProbeFailure }
      return { ok: true as const, health: { ...answer.value, name } as Proven }
    })

    const probeIdentity = Effect.fn("CommunitySync.probeIdentity")(function* (route: string, budgetMs?: number) {
      const probed = yield* probeDetailed(route, budgetMs)
      return probed.ok ? probed.health : undefined
    })

    const failureRank: Record<ProbeFailure, number> = { unreachable: 0, busy: 1, "not-joined": 2, "wrong-identity": 3 }
    const worse = (current: ProbeFailure | undefined, next: ProbeFailure): ProbeFailure =>
      current === undefined || failureRank[next] > failureRank[current] ? next : current

    const proveAt = Effect.fn("CommunitySync.proveAt")(function* (to: string, addresses: readonly string[]) {
      let failure: ProbeFailure | undefined
      for (const address of addresses) {
        const probed = yield* probeDetailed(address)
        if (!probed.ok) {
          failure = worse(failure, probed.failure)
          continue
        }
        if (probed.health.networkID !== to) {
          failure = worse(failure, "wrong-identity")
          continue
        }
        yield* peers.verified(to, InstanceIdentityStore.cleanName(probed.health.name))
        return { ok: true as const, address, health: probed.health }
      }
      return { ok: false as const, failure: (failure ?? "unreachable") as ProbeFailure }
    })

    const describeProbeFailure = (failure: ProbeFailure, tried: number): string => {
      switch (failure) {
        case "unreachable":
          return `Nothing answered at ${tried === 1 ? "the one address" : `any of the ${tried} addresses`} known for them. Their instance may be off, or not reachable from this network.`
        case "busy":
          return "Their instance is turning requests away for now (too many at once). Try again in a minute."
        case "not-joined":
          return "Their instance answered, but its Swarm is switched off or it is in offline mode."
        case "wrong-identity":
          return "Something answered at their address but could not prove it holds their key. Nothing was sent to it."
      }
    }

    const describeRefusal = (refused: string): string => {
      switch (refused) {
        case "unreadable":
          return "Their instance could not open the sealed message, so it was not kept."
        case "unverified":
          return "Their instance could not verify this instance's signature on the message."
        case "unproven":
          return "Their instance rejected the message's proof of work."
        case "not-for-us":
          return "The instance that answered is not the one the message was sealed to."
        case "too-large":
          return `The message is larger than ${CommunityDirect.MAX_BODY_BYTES / 1024} KB.`
        default:
          return "Their instance refused it, for a reason this version does not recognise."
      }
    }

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
      sendDirect: Effect.fn("CommunitySync.sendDirect")(function* (
        to: string,
        body: string,
        options?: { readonly kind?: CommunityDirect.Kind },
      ) {
        if (!speaks())
          return {
            sent: false,
            reason: "offline",
            detail: "This instance's Swarm is switched off or it is in offline mode, so nothing was sent.",
          } satisfies Sent
        if (Buffer.byteLength(body, "utf8") > CommunityDirect.MAX_BODY_BYTES)
          return { sent: false, reason: "too-large", detail: describeRefusal("too-large") } satisfies Sent

        const addresses = yield* dialableRoutes(to)
        if (addresses.length === 0)
          return {
            sent: false,
            reason: "no-route",
            detail: "No address is known for this instance. Ask its owner for one, or find it on your network.",
          } satisfies Sent

        const proven = yield* proveAt(to, addresses)
        if (!proven.ok)
          return {
            sent: false,
            reason: proven.failure,
            detail: describeProbeFailure(proven.failure, addresses.length),
          } satisfies Sent
        const { health } = proven
        if (health.sealingKey === undefined || health.sealingSignature === undefined)
          return {
            sent: false,
            reason: "no-sealing-key",
            detail: "Their instance proved who it is but published no key to seal a message to.",
          } satisfies Sent

        const me = (yield* identity.identity()).networkID
        const composed = yield* direct.compose({
          to,
          sealingKey: health.sealingKey,
          sealingSignature: health.sealingSignature,
          body,
          kind: options?.kind ?? "operator",
        })
        if ("rejected" in composed)
          return {
            sent: false,
            reason: composed.rejected,
            detail:
              composed.rejected === "unverified"
                ? "Their sealing key is not signed by their identity key, so nothing was sealed to it."
                : describeRefusal(composed.rejected),
          } satisfies Sent

        const id = CommunityDirect.messageID(composed.message)
        const routes = [proven.address, ...addresses.filter((entry) => entry !== proven.address)]
        let refused: string | undefined
        for (const address of routes) {
          const ack = yield* ask(address, DM_PATH, composed.message, Ack, "POST", undefined, MAX_SMALL_RESPONSE_BYTES)
          if (ack === undefined) continue
          if (!ack.received) {
            refused = ack.refused ?? "refused"
            break
          }
          const delivered =
            ack.signature !== undefined &&
            CommunityDirect.verifyDelivery(
              { recipient: ack.by ?? "", sender: me, message: id, at: ack.at ?? 0, signature: ack.signature },
              { recipient: to, sender: me, message: id },
            )
          if (delivered) {
            yield* reached(to, address)
            const agent = CommunityAgentInbox.OUTCOMES.find((outcome) => outcome === ack.agent)
            return { sent: true, ...(agent === undefined ? {} : { agent }) } satisfies Sent
          }
        }
        if (refused !== undefined) return { sent: false, reason: "refused", detail: describeRefusal(refused) } satisfies Sent
        return {
          sent: false,
          reason: "unreachable",
          detail: "Their instance proved who it is, then stopped answering before it confirmed the message.",
        } satisfies Sent
      }),

      verifyPeer: Effect.fn("CommunitySync.verifyPeer")(function* (networkID: string) {
        if (!speaks()) return { verified: false, reason: "offline" } satisfies Verified
        const addresses = yield* dialableRoutes(networkID)
        if (addresses.length === 0) return { verified: false, reason: "no-route" } satisfies Verified
        const proven = yield* proveAt(networkID, addresses)
        if (!proven.ok) return { verified: false, reason: proven.failure } satisfies Verified
        yield* reached(networkID, proven.address)
        const name = InstanceIdentityStore.cleanName(proven.health.name)
        return { verified: true, route: proven.address, ...(name === "" ? {} : { name }) } satisfies Verified
      }),

      spreadAnnouncement: Effect.fn("CommunitySync.spreadAnnouncement")(function* (
        announcement: CommunityAnnouncement.Signed,
        except?: string,
      ) {
        if (!speaks()) return 0
        const targets = (yield* reachable).filter((peer) => peer.networkID !== except)
        const attempts = yield* Effect.all(
          targets.map((peer) =>
            ask(peer.route, ANNOUNCEMENTS_PATH, announcement, Ack, "POST", undefined, MAX_SMALL_RESPONSE_BYTES),
          ),
          { concurrency: 8 },
        )
        return attempts.filter((ack) => ack?.received === true).length
      }),

      exchangeAnnouncements: Effect.fn("CommunitySync.exchangeAnnouncements")(function* () {
        if (!speaks()) return { learned: 0, gave: 0 }
        const held = (yield* announcements.latest(CommunityAnnouncement.MAX_PER_ANSWER)).map((entry) => ({
          key: entry.key,
          at: entry.at,
          title: entry.title,
          body: entry.body,
          signature: entry.signature,
        }))
        let learned = 0
        let gave = 0
        for (const peer of yield* reachable) {
          const swapped = yield* exchangeWith({
            route: peer.route,
            path: ANNOUNCEMENTS_PATH,
            schema: AnnouncementList,
            items: (answer) => answer.announcements.slice(0, CommunityAnnouncement.MAX_PER_ANSWER),
            held,
            keyOf: CommunityAnnouncement.idOf,
            take: (candidate) =>
              announcements.receive(candidate).pipe(
                Effect.map((result) => ({ key: CommunityAnnouncement.idOf(candidate), learned: "stored" in result })),
              ),
          })
          if (swapped === undefined) continue
          learned += swapped.learned
          gave += swapped.gave
        }
        return { learned, gave }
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
          yield* peers.verified(to, InstanceIdentityStore.cleanName(health.name))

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
        const held = [...(yield* successions.known())].slice(0, MAX_SUCCESSIONS_PER_ANSWER)
        let told = 0
        let learned = 0
        for (const peer of yield* reachable) {
          if (announce !== undefined) {
            const ack = yield* ask(peer.route, SUCCESSION_PATH, announce, Ack, "POST", undefined, MAX_SMALL_RESPONSE_BYTES)
            if (ack !== undefined) told++
          }
          const claimed: CommunitySuccession.Statement[] = []
          const swapped = yield* exchangeWith({
            route: peer.route,
            path: SUCCESSION_PATH,
            schema: Successions,
            items: (answer) => answer.statements.slice(0, MAX_SUCCESSIONS_PER_ANSWER),
            held,
            keyOf: (statement) => statement.signature,
            take: (statement) =>
              Effect.gen(function* () {
                claimed.push(statement)
                return { key: statement.signature, learned: yield* successions.remember(statement) }
              }),
          })
          if (swapped === undefined) continue
          yield* reached(peer.networkID, peer.route)
          learned += swapped.learned
          told += swapped.gave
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
          if (health !== undefined)
            return { networkID: health.networkID, route, name: InstanceIdentityStore.cleanName(health.name) }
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
            yield* peers.verified(health.networkID, InstanceIdentityStore.cleanName(health.name))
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
    CommunityAnnouncement.node,
    CommunityObservation.node,
    InstanceIdentityStore.node,
    httpClient,
  ],
})
