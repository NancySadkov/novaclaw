import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { Database } from "@novaclaw/core/database/database"
import { CommunityAnswer } from "@novaclaw/core/community/answer"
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
import { Duration, Effect, Option, Semaphore, Stream } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import { InvalidRequestError } from "../errors"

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

            const found = yield* Effect.promise(() => MDNS.browse())
            const lan = found.map((entry) => entry.url)
            const supplied = ctx.payload.addresses ?? []
            const stored = CommunityConsent.storedConfig() as
              | { community?: { seeds?: { enabled?: boolean; host?: string }; announce?: string } }
              | undefined
            const seedHost = stored?.community?.seeds?.host ?? CommunitySeeds.DEFAULT_SEED_HOST
            const seeds = yield* CommunitySeeds.resolve({
              ...(stored?.community?.seeds === undefined ? {} : { settings: stored.community.seeds }),
            })

            const announce = stored?.community?.announce
            bridge.fork(
              Effect.gen(function* () {
                const viaDht = yield* dht.find(announce === undefined ? {} : { announce })
                if (viaDht.length > 0) yield* sync.learnFrom(viaDht, "dht")
                yield* Log.event("community.dht.searched", { "community.peers": viaDht.length })
              }).pipe(
                Effect.catchCause(() => Effect.void),
              ),
            )

            yield* sync.learnFrom(lan, "lan")
            yield* sync.learnFrom(seeds, "dns")
            yield* sync.learnFrom(supplied, "manual")
            const exchange = yield* sync.discover()

            yield* sync.successions(undefined)
            return {
              learned: exchange.learned,
              asked: exchange.asked,
              peers: (yield* peersStore.list()).length,
              seedsAsked: stored?.community?.seeds?.enabled !== false && seedHost !== undefined,
              seedsFound: seeds.length,
            }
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
            return {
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
          yield* direct.receive(ctx.payload)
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
            by: unsigned.recipient,
            at,
            signature: signature.toString("base64url"),
          } as const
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
          const bytes =
            ctx.query.challenge === undefined
              ? undefined
              : InstanceIdentityStore.identityProofBytes(ctx.query.challenge)
          const proof = bytes === undefined ? undefined : yield* selfIdentity.sign(bytes)
          return {
            networkID: self.networkID,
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
