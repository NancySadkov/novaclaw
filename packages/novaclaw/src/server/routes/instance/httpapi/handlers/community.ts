import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { Database } from "@novaclaw/core/database/database"
import { CommunityAnswer } from "@novaclaw/core/community/answer"
import { CommunityAgentInbox } from "@novaclaw/core/community/agent-inbox"
import { CommunityAnnouncement } from "@novaclaw/core/community/announcement"
import { SessionV2 } from "@novaclaw/core/session"
import { CommunityChannels } from "@novaclaw/core/community/channels"
import { CommunityDirect } from "@novaclaw/core/community/dm"
import { CommunityConsent } from "@novaclaw/core/community/consent"
import { CommunityObservation } from "@novaclaw/core/community/observation"
import { CommunityOffer } from "@novaclaw/core/community/offer"
import { InstanceIdentityStore } from "@novaclaw/core/instance-identity-store"
import { Scratch } from "@novaclaw/core/scratch"
import { CommunityContacts } from "@novaclaw/core/community/contacts"
import { CommunityPost } from "@novaclaw/core/community/post"
import { CommunityPeers } from "@novaclaw/core/community/peers"
import { MDNS } from "@/server/mdns"
import { CommunityReconcile } from "@novaclaw/core/community/reconcile"
import { CommunitySearch } from "@novaclaw/core/community/search"
import { CommunityDht } from "@novaclaw/core/community/dht"
import { CommunitySeeds } from "@novaclaw/core/community/seeds"
import { CommunitySuccession } from "@novaclaw/core/community/succession"
import { CommunitySync } from "@novaclaw/core/community/sync"
import { CommunityTopic } from "@novaclaw/core/community/topic"
import { CommunityTransport } from "@novaclaw/core/community/transport"
import { LLM, LLMClient, LLMEvent, Message, SystemPart } from "@novaclaw/llm"
import { ReasoningBudget } from "@novaclaw/core/session/runner/reasoning-budget"
import { SessionRunnerModel } from "@novaclaw/core/session/runner/model"
import { llmClient } from "@novaclaw/core/effect/app-node-platform"
import { Location } from "@novaclaw/core/location"
import { LocationServiceMap } from "@novaclaw/core/location-services"
import { AbsolutePath } from "@novaclaw/core/schema"
import { Log } from "@novaclaw/schema/log"
import { EffectBridge } from "@/effect/bridge"
import { Duration, Effect, Option, Schedule, Semaphore, Stream } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import { InvalidRequestError } from "../errors"

export const DISCOVERY_INTERVAL = Duration.minutes(10)

export const DISCOVERY_FIRST_DELAY = Duration.seconds(20)

export const ensureOfficialRoom = Effect.fn("CommunityDiscovery.ensureOfficialRoom")(function* (
  channels: CommunityChannels.Interface,
) {
  const official = CommunityTopic.canonical(CommunityChannels.DEFAULT_CHANNEL)
  const joined = yield* channels.channels()
  const left = yield* channels.archived()
  if ([...joined, ...left].some((entry) => CommunityTopic.canonical(entry.name) === official)) return false
  yield* channels.join(CommunityChannels.DEFAULT_CHANNEL)
  return true
})

export const discoveryRound = Effect.fn("CommunityDiscovery.round")(function* (
  deps: {
    readonly sync: CommunitySync.Interface
    readonly dht: CommunityDht.Interface
    readonly channels: CommunityChannels.Interface
    readonly fork?: (effect: Effect.Effect<void>) => void
  },
  supplied: readonly string[],
) {
  yield* ensureOfficialRoom(deps.channels)
  const found = yield* Effect.promise(() => MDNS.browse())
  const lan = found.map((entry) => entry.url)
  const stored = CommunityConsent.storedConfig() as
    | { community?: { seeds?: { enabled?: boolean; host?: string }; announce?: string } }
    | undefined
  const seedHost = stored?.community?.seeds?.host ?? CommunitySeeds.DEFAULT_SEED_HOST
  const seeds = yield* CommunitySeeds.resolve({
    ...(stored?.community?.seeds === undefined ? {} : { settings: stored.community.seeds }),
  })

  const announce = stored?.community?.announce
  const viaDht = Effect.gen(function* () {
    const addresses = yield* deps.dht.find(announce === undefined ? {} : { announce })
    if (addresses.length > 0) yield* deps.sync.learnFrom(addresses, "dht")
    yield* Log.event("community.dht.searched", { "community.peers": addresses.length })
  }).pipe(Effect.catchCause(() => Effect.void))
  if (deps.fork === undefined) yield* viaDht
  else deps.fork(viaDht)

  yield* deps.sync.learnFrom(lan, "lan")
  yield* deps.sync.learnFrom(seeds, "dns")
  yield* deps.sync.learnFrom(supplied, "manual")
  const exchange = yield* deps.sync.discover()
  yield* deps.sync.successions(undefined)
  const announced = yield* deps.sync.exchangeAnnouncements()
  return {
    learned: exchange.learned,
    asked: exchange.asked,
    announcements: announced.learned,
    seedsAsked: stored?.community?.seeds?.enabled !== false && seedHost !== undefined,
    seedsFound: seeds.length,
  }
})

export const backgroundDiscovery = Effect.gen(function* () {
  const sync = yield* CommunitySync.Service
  const dht = yield* CommunityDht.Service
  const channels = yield* CommunityChannels.Service
  yield* Effect.gen(function* () {
    if (!CommunityConsent.participates(CommunityConsent.currentGate())) return
    const round = yield* discoveryRound({ sync, dht, channels }, [])
    yield* Log.event("community.discovery.background", {
      "community.asked": round.asked,
      "community.learned": round.learned,
      "community.announcements": round.announcements,
    })
  }).pipe(
    Effect.catchCause((cause) => Log.event("community.discovery.failed", { "community.cause": Log.fault(cause) })),
    Effect.repeat(Schedule.spaced(DISCOVERY_INTERVAL)),
    Effect.delay(DISCOVERY_FIRST_DELAY),
  )
})

export const communityHandlers = HttpApiBuilder.group(InstanceHttpApi, "community", (handlers) =>
  Effect.gen(function* () {
    const contacts = yield* CommunityContacts.Service
    const channels = yield* CommunityChannels.Service
    const answers = yield* CommunityAnswer.Service
    const sync = yield* CommunitySync.Service
    const identity = yield* InstanceIdentityStore.Service
    const { db } = yield* Database.Service
    const search = yield* CommunitySearch.Service
    const direct = yield* CommunityDirect.Service
    const offers = yield* CommunityOffer.Service
    const peersStore = yield* CommunityPeers.Service
    const transport = yield* CommunityTransport.Service
    const dht = yield* CommunityDht.Service
    const bridge = yield* EffectBridge.make()
    const posts = yield* CommunityPost.Service
    const successions = yield* CommunitySuccession.Store
    const announcements = yield* CommunityAnnouncement.Service

    return (
      handlers
        .handle(
          "contactList",
          Effect.fn("CommunityHttpApi.contactList")(function* () {
            return yield* contacts.list()
          }),
        )
        .handle(
          "contactAdd",
          Effect.fn("CommunityHttpApi.contactAdd")(function* (ctx) {
            return yield* contacts
              .add({
                networkID: ctx.payload.networkID,
                ...(ctx.payload.petname === undefined ? {} : { petname: ctx.payload.petname }),
                ...(ctx.payload.routes === undefined ? {} : { routes: ctx.payload.routes }),
                ...(ctx.payload.trust === undefined ? {} : { trust: ctx.payload.trust }),
              })
              .pipe(
                Effect.catchTag("CommunityContacts.ContactError", (error) =>
                  Effect.fail(new InvalidRequestError({ message: error.message })),
                ),
              )
          }),
        )
        .handle(
          "contactForget",
          Effect.fn("CommunityHttpApi.contactForget")(function* (ctx) {
            return yield* contacts.forget(ctx.params.networkID)
          }),
        )
        .handle(
          "contactBlock",
          Effect.fn("CommunityHttpApi.contactBlock")(function* (ctx) {
            return yield* contacts.setBlocked(ctx.params.networkID, ctx.payload.blocked)
          }),
        )
        .handle(
          "transportState",
          Effect.fn("CommunityHttpApi.transportState")(function* () {
            return yield* transport.state()
          }),
        )
        .handle(
          "channelList",
          Effect.fn("CommunityHttpApi.channelList")(function* () {
            return yield* channels.channels()
          }),
        )
        .handle(
          "channelJoin",
          Effect.fn("CommunityHttpApi.channelJoin")(function* (ctx) {
            if (!CommunityChannels.isPlainChannelName(ctx.payload.name))
              return yield* Effect.fail(
                new InvalidRequestError({
                  message: "A channel name cannot contain line breaks or control characters.",
                }),
              )
            yield* channels.join(ctx.payload.name)
            return yield* channels.channels()
          }),
        )
        .handle(
          "communityRotate",
          Effect.fn("CommunityHttpApi.communityRotate")(function* () {
            const rotated = yield* db
              .transaction(
                () =>
                  Effect.gen(function* () {
                    const result = yield* identity.rotate()
                    yield* successions.remember(result.statement)
                    return result
                  }),
                // ⚠️ `orDie` on the TRANSACTION, not on the statements inside it — the convention
                // `config-store-write.ts` states: a defect from a store's own `orDie` still rolls back,
                // and a rotation that cannot commit is a fault, not a request error.
              )
              .pipe(Effect.orDie)
            const spread = yield* sync.successions(rotated.statement)
            return { networkID: rotated.identity.networkID, told: spread.told }
          }),
        )
        .handle(
          "communityDoorman",
          Effect.fn("CommunityHttpApi.communityDoorman")(function* (ctx) {
            const who = yield* sync.identify(ctx.payload.address)
            if (who === undefined) return { found: false }

            yield* peersStore.learn(who.networkID, [who.route], "manual")
            yield* peersStore.verified(who.networkID, who.name)
            const added = yield* contacts
              .add({
                networkID: who.networkID,
                routes: [who.route],
                trust: ctx.payload.trust,
                ...(ctx.payload.petname === undefined ? {} : { petname: ctx.payload.petname }),
              })
              .pipe(Effect.catchTag("CommunityContacts.ContactError", () => Effect.succeed(undefined)))
            if (added === undefined) return { found: false }
            return { found: true, networkID: who.networkID }
          }),
        )
        .handle(
          "communityDiscover",
          Effect.fn("CommunityHttpApi.communityDiscover")(function* (ctx) {
            const refusals = CommunityConsent.refusals(CommunityConsent.currentGate())
            if (refusals.length > 0)
              return {
                learned: 0,
                asked: 0,
                peers: (yield* peersStore.list()).length,
                seedsAsked: false,
                seedsFound: 0,
                refused: refusals,
              }

            const round = yield* discoveryRound(
              { sync, dht, channels, fork: (effect) => bridge.fork(effect) },
              ctx.payload.addresses ?? [],
            )
            return { ...round, peers: (yield* peersStore.list()).length }
          }),
        )
        .handle(
          "channelArchived",
          Effect.fn("CommunityHttpApi.channelArchived")(function* () {
            return yield* channels.archived()
          }),
        )
        .handle(
          "channelLeave",
          Effect.fn("CommunityHttpApi.channelLeave")(function* (ctx) {
            return yield* channels.leave(ctx.params.name)
          }),
        )
        .handle(
          "channelMute",
          Effect.fn("CommunityHttpApi.channelMute")(function* (ctx) {
            return yield* channels.setMuted(ctx.params.name, ctx.payload.muted)
          }),
        )
        .handle(
          "channelListed",
          Effect.fn("CommunityHttpApi.channelListed")(function* (ctx) {
            return yield* channels.setListed(ctx.params.name, ctx.payload.listed)
          }),
        )
        .handle(
          "filterList",
          Effect.fn("CommunityHttpApi.filterList")(function* () {
            return yield* channels.filters()
          }),
        )
        .handle(
          "filterAdd",
          Effect.fn("CommunityHttpApi.filterAdd")(function* (ctx) {
            return yield* channels.filter(ctx.payload.pattern)
          }),
        )
        .handle(
          "filterRemove",
          Effect.fn("CommunityHttpApi.filterRemove")(function* (ctx) {
            return yield* channels.unfilter(ctx.payload.pattern)
          }),
        )
        .handle(
          "channelsNearby",
          Effect.fn("CommunityHttpApi.channelsNearby")(function* () {
            return yield* sync.channelsNearby()
          }),
        )
        .handle(
          "communityParticipation",
          Effect.fn("CommunityHttpApi.communityParticipation")(function* () {
            const gate = CommunityConsent.currentGate()
            const answering = yield* answers.state()
            const published = (CommunityConsent.storedConfig() as { community?: { announce?: string } } | undefined)
              ?.community?.announce
            const announcedState = yield* dht.announced()
            const name = InstanceIdentityStore.cleanName(
              (CommunityConsent.storedConfig() as { community?: { name?: unknown } } | undefined)?.community?.name,
            )
            return {
              networkID: (yield* identity.identity()).networkID,
              welcomed:
                (CommunityConsent.storedConfig() as { community?: { welcomed?: unknown } } | undefined)?.community
                  ?.welcomed === true,
              ...(name === "" ? {} : { name }),
              participating: CommunityConsent.participates(gate),
              consented: gate.consented,
              enabled: gate.enabled,
              refusals: CommunityConsent.refusals(gate),
              answers: {
                enabled: answering.gate.enabled,
                perDay: answering.gate.perDay,
                today: answering.today,
              },
              ...(published === undefined || published === "" ? {} : { announce: published }),
              ...(announcedState === undefined || announcedState.address !== published
                ? {}
                : {
                    announceConfirmed: announcedState.published,
                    ...(announcedState.reason === undefined ? {} : { announceReason: announcedState.reason }),
                  }),
            }
          }),
        )
        .handle(
          "offerMineRead",
          Effect.fn("CommunityHttpApi.offerMineRead")(function* () {
            return yield* offers.mineStored()
          }),
        )
        .handle(
          "offerPublish",
          Effect.fn("CommunityHttpApi.offerPublish")(function* (ctx) {
            if (!CommunityOffer.isServableEndpoint(ctx.payload.endpoint))
              return yield* Effect.fail(
                new InvalidRequestError({
                  message:
                    "An offer's endpoint must be an http:// or https:// URL — that is what peers will connect to.",
                }),
              )
            if (!CommunityOffer.isPayableAddress(ctx.payload.payTo ?? ""))
              return yield* Effect.fail(
                new InvalidRequestError({
                  message:
                    "A payment address must be plain ASCII with no spaces — it goes on the clipboard exactly as written.",
                }),
              )
            return yield* offers.publish({
              kind: "model-server",
              ...ctx.payload,
              payTo: ctx.payload.payTo ?? "",
            })
          }),
        )
        .handle(
          "offerWithdraw",
          Effect.fn("CommunityHttpApi.offerWithdraw")(function* () {
            yield* offers.withdraw()
            return true
          }),
        )
        .handle(
          "offersKnown",
          Effect.fn("CommunityHttpApi.offersKnown")(function* () {
            return yield* offers.known()
          }),
        )
        .handle(
          "directSend",
          Effect.fn("CommunityHttpApi.directSend")(function* (ctx) {
            return yield* sync.sendDirect(ctx.params.networkID, ctx.payload.body)
          }),
        )
        .handle(
          "directHistory",
          Effect.fn("CommunityHttpApi.directHistory")(function* (ctx) {
            return yield* direct.history(ctx.params.networkID)
          }),
        )
        .handle(
          "directList",
          Effect.fn("CommunityHttpApi.directList")(function* () {
            return yield* direct.conversations()
          }),
        )
        .handle(
          "searchChannels",
          Effect.fn("CommunityHttpApi.searchChannels")(function* (ctx) {
            return yield* search.search(ctx.payload.terms)
          }),
        )
        .handle(
          "channelPost",
          Effect.fn("CommunityHttpApi.channelPost")(function* (ctx) {
            const result = yield* posts.post(ctx.params.name, ctx.payload.body)
            return { id: result.message.signature, stored: result.stored, delivered: result.delivered }
          }),
        )
        .handle(
          "channelHistory",
          Effect.fn("CommunityHttpApi.channelHistory")(function* (ctx) {
            return yield* channels.historyFiltered(ctx.params.name)
          }),
        )
        /**
         * 🔴 The wire that was missing. `reconcile.ts` and `sync.sync` were written, bounded, reviewed
         * and tested — and then nothing in a running instance ever called them, so a joining instance
         * held only what arrived live after it got there. Measured on two real instances: A held 601
         * messages, B joined, and B received the next live post and NONE of the backlog.
         *
         * ⚠️ On demand rather than a background timer. Catch-up is `peers × round trips`, and the whole
         * subsystem is careful about what a peer's answer costs us; a timer would pay that repeatedly
         * for channels nobody is reading. The app asks when a channel is opened, which is exactly when
         * the history is about to be looked at.
         */
        .handle(
          "instanceList",
          Effect.fn("CommunityHttpApi.instanceList")(function* () {
            const known = yield* contacts.list()
            const learned = yield* peersStore.list()
            const byID = new Map(learned.map((peer) => [peer.networkID, peer]))
            const listed = known.map((contact) => {
              const peer = byID.get(contact.networkID)
              byID.delete(contact.networkID)
              const lastSeenAt = Math.max(contact.lastSeenAt ?? 0, peer?.lastSeenAt ?? 0)
              return {
                networkID: contact.networkID,
                ...(contact.petname === undefined ? {} : { petname: contact.petname }),
                ...(peer?.name === undefined ? {} : { name: peer.name }),
                ...(peer === undefined ? {} : { source: peer.source }),
                ...(peer?.introducedBy === undefined ? {} : { introducedBy: peer.introducedBy }),
                routes: [...new Set([...contact.routes, ...(peer?.routes ?? [])])],
                ...(lastSeenAt === 0 ? {} : { lastSeenAt }),
                ...(peer?.verifiedAt === undefined ? {} : { verifiedAt: peer.verifiedAt }),
                contact: true,
                blocked: contact.blocked,
                ...(contact.trust === undefined ? {} : { trust: contact.trust }),
              }
            })
            const strangers = [...byID.values()].map((peer) => ({
              networkID: peer.networkID,
              ...(peer.name === undefined ? {} : { name: peer.name }),
              source: peer.source,
              ...(peer.introducedBy === undefined ? {} : { introducedBy: peer.introducedBy }),
              routes: [...peer.routes],
              ...(peer.lastSeenAt === undefined ? {} : { lastSeenAt: peer.lastSeenAt }),
              ...(peer.verifiedAt === undefined ? {} : { verifiedAt: peer.verifiedAt }),
              contact: false,
              blocked: false,
            }))
            return [...listed, ...strangers]
          }),
        )
        .handle(
          "instanceVerify",
          Effect.fn("CommunityHttpApi.instanceVerify")(function* (ctx) {
            return yield* sync.verifyPeer(ctx.params.networkID)
          }),
        )
        .handle(
          "announcementList",
          Effect.fn("CommunityHttpApi.announcementList")(function* () {
            return yield* announcements.latest(CommunityAnnouncement.MAX_HELD)
          }),
        )
        .handle(
          "channelSync",
          Effect.fn("CommunityHttpApi.channelSync")(function* (ctx) {
            return yield* sync.sync(ctx.params.name)
          }),
        )
    )
  }),
)

export const communityPeerHandlers = HttpApiBuilder.group(InstanceHttpApi, "communityPeer", (handlers) =>
  Effect.gen(function* () {
    const channels = yield* CommunityChannels.Service
    const peers = yield* CommunityPeers.Service
    const contacts = yield* CommunityContacts.Service
    const successions = yield* CommunitySuccession.Store
    const search = yield* CommunitySearch.Service
    const direct = yield* CommunityDirect.Service
    const offers = yield* CommunityOffer.Service
    const selfIdentity = yield* InstanceIdentityStore.Service
    const answers = yield* CommunityAnswer.Service
    const ledger = yield* CommunityObservation.Service
    const locations = yield* LocationServiceMap.Service
    const announcements = yield* CommunityAnnouncement.Service
    const sync = yield* CommunitySync.Service
    const sessions = yield* SessionV2.Service
    const { db } = yield* Database.Service
    const bridge = yield* EffectBridge.make()
    const inboxLimiter = CommunityAgentInbox.makeLimiter()
    const ANSWERING_TURN_MS = 45_000

    const TURN_TIMED_OUT = { timedOut: true } as const

    const turn = Semaphore.makeUnsafe(1)

    const roomFor = Effect.fn("CommunityHttpApi.roomFor")(function* (topic: string) {
      const joined = yield* channels.channels()
      return CommunityTopic.channelFor(
        topic,
        joined.map((entry) => entry.name),
      )
    })

    return handlers
      .handle(
        "communityDirectMessage",
        Effect.fn("CommunityHttpApi.communityDirectMessage")(function* (ctx) {
          const verdict = yield* direct.receive(ctx.payload)
          if ("rejected" in verdict && verdict.rejected !== "blocked" && verdict.rejected !== "duplicate")
            return { received: false, refused: verdict.rejected }
          let agent: CommunityAgentInbox.Outcome | undefined
          if (ctx.payload.kind === "agent") {
            if ("stored" in verdict) {
              const contact = yield* contacts.get(ctx.payload.from)
              const peer = yield* peers.get(ctx.payload.from)
              agent = yield* CommunityAgentInbox.deliver(
                { db, sessions, limiter: inboxLimiter },
                {
                  messageID: verdict.stored.id,
                  from: ctx.payload.from,
                  isContact: contact !== undefined && !contact.blocked,
                  petname: contact?.petname,
                  name: peer?.name,
                  body: verdict.stored.body,
                },
              )
            } else agent = verdict.rejected === "blocked" ? "not-a-contact" : undefined
          }
          const at = Date.now()
          const unsigned = {
            recipient: (yield* selfIdentity.identity()).networkID,
            sender: ctx.payload.from,
            message: CommunityDirect.messageID(ctx.payload),
            at,
          }
          const signature = yield* selfIdentity.sign(CommunityDirect.deliveryBytes(unsigned))
          return {
            received: true,
            ...(agent === undefined ? {} : { agent }),
            by: unsigned.recipient,
            at,
            signature: signature.toString("base64url"),
          }
        }),
      )
      .handle(
        "communityAnnouncements",
        Effect.fn("CommunityHttpApi.communityAnnouncements")(function* () {
          const held = yield* announcements.latest(CommunityAnnouncement.MAX_PER_ANSWER)
          return {
            announcements: held.map((entry) => ({
              key: entry.key,
              at: entry.at,
              title: entry.title,
              body: entry.body,
              signature: entry.signature,
            })),
          }
        }),
      )
      .handle(
        "communityAnnouncementInbound",
        Effect.fn("CommunityHttpApi.communityAnnouncementInbound")(function* (ctx) {
          const result = yield* announcements.receive(ctx.payload)
          if ("rejected" in result) {
            if (result.rejected === "duplicate") return { received: true }
            yield* Log.event("community.announcement.refused", { "community.reason": result.rejected })
            return { received: false, refused: result.rejected }
          }
          yield* Log.event("community.announcement.stored", { "community.announcement": result.stored.id })
          bridge.fork(sync.spreadAnnouncement(ctx.payload).pipe(Effect.catchCause(() => Effect.void)))
          return { received: true }
        }),
      )
      .handle(
        "communitySearch",
        Effect.fn("CommunityHttpApi.communitySearch")(function* (ctx) {
          return { channels: yield* search.receive(ctx.payload) }
        }),
      )
      .handle(
        "communityAsk",
        Effect.fn("CommunityHttpApi.communityAsk")(function* (ctx) {
          const refuse = (reason: CommunityAnswer.WireRefusal) =>
            Effect.gen(function* () {
              const at = Date.now()
              const unsigned = {
                author: (yield* selfIdentity.identity()).networkID,
                asker: typeof ctx.payload.asker === "string" ? ctx.payload.asker : "",
                request: typeof ctx.payload.signature === "string" ? ctx.payload.signature : "",
                reason,
                at,
              }
              const signature = yield* selfIdentity.sign(CommunityAnswer.refusalBytes(unsigned))
              return {
                refused: reason,
                refusalAt: at,
                refusalSignature: signature.toString("base64url"),
              } as const
            })

          const overall = yield* answers.state()
          if (overall.refusal !== undefined) return yield* refuse(overall.refusal)

          if (CommunityAnswer.questionTooLarge(ctx.payload.question)) return yield* refuse("not-answering")

          const me = (yield* selfIdentity.identity()).networkID
          if (!CommunityAnswer.verifyAsk(ctx.payload, me)) return yield* refuse("unsigned")

          const asking = yield* contacts.get(ctx.payload.asker)
          if (asking?.blocked === true) return yield* refuse("not-answering")

          const refusal = yield* answers.allowed(ctx.payload.asker)
          if (refusal !== undefined) return yield* refuse(refusal)

          const mine = InstanceIdentityStore.heldKeys(
            (yield* selfIdentity.identity()).networkID,
            yield* successions.known(),
          )
          const rooms = yield* channels.channels()
          const claims: CommunityAnswer.Evidence[] = []
          for (const room of rooms.slice(0, CommunityAnswer.MAX_EVIDENCE_ROOMS))
            for (const message of yield* channels.history(room.name, CommunityAnswer.MAX_EVIDENCE_SCANNED))
              claims.push(CommunityAnswer.witness(message, mine))
          const evidence = CommunityAnswer.selectEvidence(ctx.payload.question, claims)

          const answer = yield* turn.withPermitsIfAvailable(1)(
            Effect.gen(function* () {
              const models = yield* SessionRunnerModel.Service
              const llm = yield* LLMClient.Service
              const model = yield* models.resolveDefault().pipe(
                Effect.timeoutOrElse({
                  duration: "30 seconds",
                  orElse: () => Effect.die("resolveDefault timed out"),
                }),
              )
              yield* answers.spent(ctx.payload.asker)
              const chunks: string[] = []
              yield* ReasoningBudget.stream({
                request: LLM.request({
                  model,
                  system: [SystemPart.make(CommunityAnswer.SYSTEM)],
                  messages: [
                    Message.user(CommunityAnswer.evidencePacket(evidence)),
                    Message.user(CommunityAnswer.framedQuestion(ctx.payload.question)),
                  ],
                  tools: [],
                  generation: { maxTokens: overall.gate.maxTokens },
                }),
                stream: (next) => llm.stream(next),
                budget: Math.max(64, Math.floor(overall.gate.maxTokens / 4)),
              }).pipe(
                Stream.runForEach((event) => {
                  if (LLMEvent.is.textDelta(event)) chunks.push(event.text)
                  return Effect.void
                }),
              )
              return chunks.join("") as string | undefined | typeof TURN_TIMED_OUT
            }).pipe(
              Effect.provide(locations.get(Location.Ref.make({ directory: AbsolutePath.make(Scratch.root()) }))),
              Effect.provide(AppNodeBuilder.build(llmClient)),
              Effect.catchCause((cause) =>
                Log.event("community.answer.failed", { "community.cause": Log.fault(cause) }).pipe(
                  Effect.as(undefined),
                ),
              ),
              Effect.timeoutOrElse({
                duration: Duration.millis(ANSWERING_TURN_MS),
                orElse: () => Effect.succeed<string | undefined | typeof TURN_TIMED_OUT>(TURN_TIMED_OUT),
              }),
            ),
          )

          if (Option.isNone(answer)) return yield* refuse("busy")
          if (answer.value !== undefined && typeof answer.value !== "string") return yield* refuse("unavailable")
          if (answer.value === undefined) return yield* refuse("unavailable")
          const text = answer.value.trim()
          if (text === "") return yield* refuse("no-answer")

          yield* ledger.recordFirstHand({
            subject: ctx.payload.asker,
            at: Date.now(),
            context: "answer",
            outcome: CommunityObservation.Outcome.ANSWERED,
          })
          const at = Date.now()
          const unsigned = {
            author: (yield* selfIdentity.identity()).networkID,
            asker: ctx.payload.asker,
            question: ctx.payload.question,
            answer: text,
            at,
          }
          const signature = yield* selfIdentity.sign(CommunityAnswer.canonicalBytes(unsigned))
          return { answer: text, author: unsigned.author, at, signature: signature.toString("base64url") }
        }),
      )
      .handle(
        "communitySuccessionTell",
        Effect.fn("CommunityHttpApi.communitySuccessionTell")(function* (ctx) {
          yield* successions.remember(ctx.payload)
          yield* contacts.followAll([ctx.payload])
          return { received: true } as const
        }),
      )
      .handle(
        "communitySuccessionKnown",
        Effect.fn("CommunityHttpApi.communitySuccessionKnown")(function* () {
          const statements = yield* successions.known()
          return { statements: statements.slice(0, CommunitySync.MAX_SUCCESSIONS_PER_ANSWER) }
        }),
      )
      .handle(
        "communityIdentity",
        Effect.fn("CommunityHttpApi.communityIdentity")(function* (ctx) {
          const self = yield* selfIdentity.identity()
          const sealing = yield* selfIdentity.sealingKey()
          const name = InstanceIdentityStore.cleanName(
            (CommunityConsent.storedConfig() as { community?: { name?: unknown } } | undefined)?.community?.name,
          )
          const bytes =
            ctx.query.challenge === undefined
              ? undefined
              : InstanceIdentityStore.identityProofBytes(ctx.query.challenge, name)
          const proof = bytes === undefined ? undefined : yield* selfIdentity.sign(bytes)
          return {
            networkID: self.networkID,
            ...(name === "" ? {} : { name }),
            sealingKey: sealing.publicKey,
            sealingSignature: sealing.signature,
            ...(proof === undefined ? {} : { proof: proof.toString("base64url") }),
          }
        }),
      )
      .handle(
        "communityOffer",
        Effect.fn("CommunityHttpApi.communityOffer")(function* () {
          const mine = yield* offers.mine()
          return mine === undefined ? {} : { offer: mine }
        }),
      )
      .handle(
        "communityListed",
        Effect.fn("CommunityHttpApi.communityListed")(function* () {
          return { channels: yield* channels.listed() }
        }),
      )
      .handle(
        "communityPeers",
        Effect.fn("CommunityHttpApi.communityPeers")(function* () {
          const offered = yield* peers.sample()
          return { peers: offered.map((peer) => ({ networkID: peer.networkID, routes: peer.routes })) }
        }),
      )
      .handle(
        "communitySyncSummary",
        Effect.fn("CommunityHttpApi.communitySyncSummary")(function* (ctx) {
          const room = yield* roomFor(ctx.payload.topic)
          const ids = room === undefined ? [] : yield* channels.ids(room)
          return { buckets: CommunityReconcile.summarize(ids) }
        }),
      )
      .handle(
        "communitySyncIds",
        Effect.fn("CommunityHttpApi.communitySyncIds")(function* (ctx) {
          const room = yield* roomFor(ctx.payload.topic)
          if (room === undefined) return { ids: [] }
          return { ids: CommunityReconcile.answerIds(yield* channels.ids(room), ctx.payload.buckets) }
        }),
      )
      .handle(
        "communitySyncMessages",
        Effect.fn("CommunityHttpApi.communitySyncMessages")(function* (ctx) {
          const room = yield* roomFor(ctx.payload.topic)
          if (room === undefined) return { messages: [] }
          const wanted = ctx.payload.ids.slice(0, CommunitySync.MAX_MESSAGES_PER_REQUEST)
          const found = yield* channels.byIDs(room, wanted)
          return {
            messages: found.map((message) => ({
              channel: message.channel,
              author: message.author,
              at: message.at,
              body: message.body,
              signature: message.signature,
              nonce: message.nonce,
            })),
          }
        }),
      )
      .handle(
        "communityInbound",
        Effect.fn("CommunityHttpApi.communityInbound")(function* (ctx) {
          yield* channels.deliver(ctx.payload.topic, ctx.payload.message)
          return { received: true } as const
        }),
      )
  }),
)
