import { describe, expect } from "bun:test"
import type { Cause } from "effect"
import { Duration, Effect, Layer, Queue, Stream } from "effect"
import { Messenger } from "@novaclaw/schema/messenger"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { EventV2 } from "@novaclaw/core/event"
import { FSUtil } from "@novaclaw/core/fs-util"
import { Global } from "@novaclaw/core/global"
import { Offline } from "@novaclaw/core/offline"
import { SessionV2 } from "@novaclaw/core/session"
import { MessengerDriver } from "@novaclaw/core/messenger/driver"
import type { ChatSnapshot, ConnectContext, OutboundFile } from "@novaclaw/core/messenger/driver"
import { MessengerDrivers } from "@novaclaw/core/messenger/drivers"
import { MessengerGateway } from "@novaclaw/core/messenger/gateway"
import { MessengerPace } from "@novaclaw/core/messenger/pace"
import { MessengerStore } from "@novaclaw/core/messenger/store"
import { TelegramUserDriver } from "@novaclaw/core/messenger/driver/telegram-user"
import type { UserClient, UserClientConfig, UserMessage } from "@novaclaw/core/messenger/driver/telegram-user"
import { UserClientError } from "@novaclaw/core/messenger/driver/telegram-user"
import { WhatsAppBaileysDriver } from "@novaclaw/core/messenger/driver/whatsapp-baileys"
import type { WAClient, WALink, WAMessage } from "@novaclaw/core/messenger/driver/whatsapp-baileys"
import { WAClientError } from "@novaclaw/core/messenger/driver/whatsapp-baileys"
import { it as bareIt, testEffect } from "./lib/effect"



const CAPS: Messenger.Capabilities = {
  listChats: "full",
  files: { up: false, down: false },
  edits: false,
  threads: false,
  moderation: { delete: false, ban: false, kick: false, mute: false, pin: false },
  format: "plain",
  maxChars: 1000,
}

const CONNECT_CHALLENGE = "scan the CAPTCHA at connect"
const SEND_CHALLENGE = "verify this device before sending"
const LIST_CHALLENGE = "this session was revoked — re-link the device"

const makeFakeDriver = () => {
  const state = {
    challengeAtConnect: false,
    challengeOnSend: false,
    challengeOnRead: false,
    queue: undefined as Queue.Queue<MessengerDriver.InboundEvent, Cause.Done> | undefined,
    sent: [] as { chatID: string; text: string | undefined }[],
  }
  const driver: MessengerDriver.Driver = {
    id: "fake",
    meta: { id: "fake", name: "Fake", icon: "chat", auth: "none", settings: [], capabilities: CAPS },
    capabilities: () => CAPS,
    connect: () =>
      Effect.gen(function* () {
        if (state.challengeAtConnect) {
          state.challengeAtConnect = false
          return yield* Effect.fail(new MessengerDriver.ChallengeError({ message: CONNECT_CHALLENGE }))
        }
        const queue = yield* Queue.unbounded<MessengerDriver.InboundEvent, Cause.Done>()
        state.queue = queue
        return {
          inbound: Stream.fromQueue(queue),
          send: (chatID, message) =>
            Effect.suspend(() =>
              state.challengeOnSend
                ? Effect.fail(new MessengerDriver.ChallengeError({ message: SEND_CHALLENGE }))
                : Effect.sync(() => {
                    state.sent.push({ chatID, text: message.text })
                    return { messageID: "m" + state.sent.length }
                  }),
            ),
          listChats: () =>
            Effect.suspend(() =>
              state.challengeOnRead
                ? Effect.fail(new MessengerDriver.ChallengeError({ message: LIST_CHALLENGE }))
                : Effect.succeed([{ chatID: "770", kind: "dm", title: "Alice" } as ChatSnapshot]),
            ),
          history: () =>
            Effect.suspend(() =>
              state.challengeOnRead
                ? Effect.fail(new MessengerDriver.ChallengeError({ message: LIST_CHALLENGE }))
                : Effect.succeed([]),
            ),
        } satisfies MessengerDriver.Connection
      }),
  }
  return { driver, state }
}

const fake = makeFakeDriver()

const session = Layer.mock(SessionV2.Service, {
  prompt: () => Effect.succeed(undefined as never),
  list: () => Effect.succeed([] as never),
  get: () => Effect.fail({ _tag: "Session.NotFoundError" } as never),
  revert: {
    stage: () => Effect.die("challenge-doors: revert.stage is not part of this test"),
    clear: () => Effect.die("challenge-doors: revert.clear is not part of this test"),
    commit: () => Effect.die("challenge-doors: revert.commit is not part of this test"),
  } as never,
})

const REPLACEMENTS = [
  [
    MessengerDrivers.node,
    Layer.succeed(MessengerDrivers.Service, MessengerDrivers.Service.of(MessengerDrivers.make([fake.driver]))),
  ],
  [
    Offline.node,
    Layer.mock(Offline.Service)({
      policy: { enabled: false, allowedHosts: new Set<string>() },
      check: () => ({ allowed: true }) as const,
      egressEnv: () => undefined,
      manifest: () => ({ enabled: false, active: 0, total: 9, layers: [] }),
    }),
  ],
  [SessionV2.node, session],
  [MessengerPace.node, MessengerPace.layerWith({ sleep: () => Effect.void })],
] satisfies LayerNode.Replacements

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      EventV2.node,
      FSUtil.node,
      Global.node,
      MessengerStore.node,
      MessengerGateway.node,
    ]),
    REPLACEMENTS,
  ),
)

let seq = 0
const message = (chatID: string): MessengerDriver.InboundEvent => ({
  kind: "message",
  chat: { chatID, kind: "dm", title: "Chat " + chatID },
  messageID: "msg-" + ++seq,
  sender: { id: "u1", name: "Alice", isSelf: false },
  text: "hello",
  at: Date.now(),
})

const eventually = <A, E>(effect: Effect.Effect<A, E>, predicate: (value: A) => boolean, label: string, rounds = 200) =>
  Effect.gen(function* () {
    for (let round = 0; round < rounds; round++) {
      const value = yield* effect
      if (predicate(value)) return value
      yield* Effect.sleep(Duration.millis(25))
    }
    return yield* Effect.die(`timeout waiting for ${label}`)
  })

const parkedMessage = (status: Messenger.AccountStatus | undefined) =>
  status?.state === "challenge" ? status.message : `NOT PARKED (state: ${status?.state ?? "absent"})`

describe("MessengerGateway challenge doors (#9(c))", () => {
  it.live("🔴 a challenge parks the account at CONNECT, at SEND, and during a CHAT LISTING", () =>
    Effect.gen(function* () {
      const store = yield* MessengerStore.Service
      const gateway = yield* MessengerGateway.Service

      fake.state.challengeAtConnect = true
      const atConnect = yield* store.createAccount({
        agentID: "nova",
        driverID: "fake",
        label: "door-1",
        enabled: true,
        settings: {},
      })
      yield* gateway.reload()
      const afterConnect = yield* eventually(
        gateway.status(),
        (map) => map.get(atConnect.id)?.state === "challenge",
        "door 1 (connect) parked",
      )
      expect(parkedMessage(afterConnect.get(atConnect.id))).toContain(CONNECT_CHALLENGE)
      yield* store.removeAccount(atConnect.id)

      const sender = yield* store.createAccount({
        agentID: "nova",
        driverID: "fake",
        label: "door-2",
        enabled: true,
        settings: {},
      })
      yield* gateway.reload()
      yield* eventually(gateway.status(), (map) => map.get(sender.id)?.state === "connected", "door 2 connected")
      const queue = fake.state.queue
      if (queue === undefined) throw new Error("driver queue missing")
      yield* Queue.offer(queue, message("770"))
      yield* eventually(store.hasInbound(sender.id, "770"), (seen) => seen === true, "inbound 770")

      const reader = yield* store.createAccount({
        agentID: "nova",
        driverID: "fake",
        label: "door-3",
        enabled: true,
        settings: {},
      })
      yield* gateway.reload()
      yield* eventually(gateway.status(), (map) => map.get(reader.id)?.state === "connected", "door 3 connected")

      fake.state.challengeOnSend = true
      const sendOutcome = yield* gateway.send({ accountID: sender.id, chatID: "770", text: "hello" })
      fake.state.challengeOnSend = false
      expect(sendOutcome.kind).toBe("refused")
      expect(sendOutcome.kind === "refused" && sendOutcome.reason).toContain("verification required")
      expect(parkedMessage((yield* gateway.status()).get(sender.id))).toContain(SEND_CHALLENGE)

      fake.state.challengeOnRead = true
      expect(parkedMessage((yield* gateway.status()).get(reader.id))).toBe("NOT PARKED (state: connected)")
      yield* gateway.chats(reader.id)
      expect(parkedMessage((yield* gateway.status()).get(reader.id))).toContain(LIST_CHALLENGE)

      const historyOutcome = yield* gateway.history({ accountID: reader.id, chatID: "770", limit: 10 })
      expect(historyOutcome.ok).toBe(false)
      expect(historyOutcome.ok === false && historyOutcome.reason).toContain("isn't connected")
      expect(parkedMessage((yield* gateway.status()).get(reader.id))).toContain(LIST_CHALLENGE)

      yield* store.removeAccount(sender.id)
      yield* store.removeAccount(reader.id)
      yield* gateway.reload()
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          fake.state.challengeAtConnect = false
          fake.state.challengeOnSend = false
          fake.state.challengeOnRead = false
        }),
      ),
    ),
  )
})


const TG_ACCOUNT = {
  id: "msa_tg" as never,
  driverID: "telegram-user",
  label: "my telegram",
  enabled: true,
  settings: { apiId: "1234567", apiHash: "a".repeat(32) },
} as never as Messenger.AccountInfo

const WA_ACCOUNT = {
  id: "msa_wa" as never,
  driverID: "whatsapp",
  label: "WhatsApp",
  enabled: true,
  settings: {},
} as never as Messenger.AccountInfo

const ctxFor = (account: Messenger.AccountInfo, secret: string): ConnectContext => ({
  account,
  secret,
  cursor: { get: () => Effect.succeed(undefined), set: () => Effect.void },
})

const REVOKED = "session revoked"

const telegramClient = (): UserClient => ({
  me: async () => ({ id: "111", name: "Me" }),
  sendCode: async () => ({ phoneCodeHash: "h", via: "app" }),
  signIn: async () => undefined,
  checkPassword: async () => undefined,
  exportSession: async () => "session",
  pull: () => new Promise<readonly UserMessage[]>(() => {}),
  dialogs: async () => {
    throw new UserClientError({ kind: "challenge", message: REVOKED })
  },
  history: async () => {
    throw new UserClientError({ kind: "challenge", message: REVOKED })
  },
  sendText: async () => ({ messageID: "1" }),
  sendFile: async () => ({ messageID: "1" }),
  downloadFile: async () => new Uint8Array(),
  close: async () => undefined,
})

const whatsappClient = (): WAClient => ({
  me: async () => ({ id: "me@wa", name: "Me" }),
  startLink: async () => ({}) as WALink,
  currentLink: () => ({}) as WALink,
  waitForOpen: async () => undefined,
  exportAuth: async () => "blob",
  pull: () => new Promise<readonly WAMessage[]>(() => {}),
  chats: async () => {
    throw new WAClientError({ kind: "logged-out" })
  },
  history: async () => {
    throw new WAClientError({ kind: "logged-out" })
  },
  sendText: async () => {
    throw new WAClientError({ kind: "logged-out" })
  },
  sendFile: async (_chatID: string, _file: OutboundFile) => {
    throw new WAClientError({ kind: "logged-out" })
  },
  downloadFile: async () => new Uint8Array(),
  close: async () => undefined,
})

describe("linked-account drivers: a challenge survives the read path", () => {
  bareIt.live("🔴 Telegram User's listChats and history raise a ChallengeError, never a demoted read failure", () =>
    Effect.gen(function* () {
      const client = telegramClient()
      const driver = TelegramUserDriver.make(async () => client)
      const failures = yield* Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* driver.connect(ctxFor(TG_ACCOUNT, "session-string-1"))
          return [
            yield* connection.listChats!().pipe(Effect.flip),
            yield* connection.history!("555", 10).pipe(Effect.flip),
          ]
        }),
      )
      for (const failure of failures) {
        expect(failure._tag).toBe("MessengerDriver.ChallengeError")
        expect(failure._tag === "MessengerDriver.ChallengeError" && failure.message).toContain(REVOKED)
      }
    }),
  )

  bareIt.live("🔴 WhatsApp maps an unlinked device to a ChallengeError on a READ and on a SEND", () =>
    Effect.gen(function* () {
      const client = whatsappClient()
      const driver = WhatsAppBaileysDriver.make(async () => client)
      const failures = yield* Effect.scoped(
        Effect.gen(function* () {
          const connection = yield* driver.connect(ctxFor(WA_ACCOUNT, "WA-SESSION-BLOB"))
          return [
            yield* connection.listChats!().pipe(Effect.flip),
            yield* connection.history!("c1@g.us", 10).pipe(Effect.flip),
            yield* connection.send("c1@g.us", { text: "hi" }).pipe(Effect.flip),
          ]
        }),
      )
      for (const failure of failures) {
        expect(failure._tag).toBe("MessengerDriver.ChallengeError")
        expect(failure._tag === "MessengerDriver.ChallengeError" && failure.message).toContain("re-link")
      }
    }),
  )
})
