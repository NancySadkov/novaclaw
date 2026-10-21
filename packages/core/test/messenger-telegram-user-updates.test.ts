import { describe, expect } from "bun:test"
import { Duration, Effect, Layer } from "effect"
import type { Messenger } from "@novaclaw/schema/messenger"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { EventV2 } from "@novaclaw/core/event"
import { FSUtil } from "@novaclaw/core/fs-util"
import { Global } from "@novaclaw/core/global"
import { Offline } from "@novaclaw/core/offline"
import { SessionV2 } from "@novaclaw/core/session"
import type { Driver } from "@novaclaw/core/messenger/driver"
import { MessengerDrivers } from "@novaclaw/core/messenger/drivers"
import { MessengerGateway } from "@novaclaw/core/messenger/gateway"
import { MessengerPace } from "@novaclaw/core/messenger/pace"
import { MessengerStore } from "@novaclaw/core/messenger/store"
import { TelegramUserDriver } from "@novaclaw/core/messenger/driver/telegram-user"
import type { UserClient, UserMessage } from "@novaclaw/core/messenger/driver/telegram-user"
import { TelegramUserMtcute } from "@novaclaw/core/messenger/driver/telegram-user-mtcute"
import { testEffect } from "./lib/effect"



type Case = "healthy" | "transient" | "revoked"

const REVOKED = "Telegram rejected this account's session (AUTH_KEY_UNREGISTERED)"

const settled = <A>(promise: Promise<A>) =>
  Effect.tryPromise({ try: () => promise, catch: (error) => error }).pipe(Effect.timeout(Duration.seconds(5)))

const failure = <A>(promise: Promise<A>) => Effect.flip(settled(promise))

const state = {
  inbox: new Map<Case, ReturnType<typeof TelegramUserMtcute.messageInbox>>(),
  revoked: new Set<Case>(),
  connects: new Map<Case, number>(),
}

const caseOf = (apiId: number): Case => (apiId === 1 ? "healthy" : apiId === 2 ? "transient" : "revoked")

const fakeClient = async (config: { apiId: number }): Promise<UserClient> => {
  const which = caseOf(config.apiId)
  const inbox = TelegramUserMtcute.messageInbox()
  state.inbox.set(which, inbox)
  state.connects.set(which, (state.connects.get(which) ?? 0) + 1)
  return {
    me: async () => {
      if (state.revoked.has(which))
        throw new TelegramUserDriver.UserClientError({ kind: "challenge", message: REVOKED })
      return { id: "111", name: "Me" }
    },
    sendCode: async () => ({ phoneCodeHash: "h", via: "app" }),
    signIn: async () => undefined,
    checkPassword: async () => undefined,
    exportSession: async () => "session",
    pull: inbox.pull,
    dialogs: async () => [],
    history: async () => [],
    sendText: async () => ({ messageID: "1" }),
    sendFile: async () => ({ messageID: "1" }),
    downloadFile: async () => new Uint8Array(),
    close: async () => undefined,
  }
}

const real = TelegramUserDriver.make(fakeClient)
const driver: Driver = { ...real, connect: (ctx) => real.connect({ ...ctx, secret: "session-blob" }) }

const session = Layer.mock(SessionV2.Service, {
  prompt: () => Effect.succeed(undefined as never),
  list: () => Effect.succeed([] as never),
  get: () => Effect.fail({ _tag: "Session.NotFoundError" } as never),
  revert: {
    stage: () => Effect.die("telegram-user-updates: revert.stage is not part of this test"),
    clear: () => Effect.die("telegram-user-updates: revert.clear is not part of this test"),
    commit: () => Effect.die("telegram-user-updates: revert.commit is not part of this test"),
  } as never,
})

const REPLACEMENTS = [
  [
    MessengerDrivers.node,
    Layer.succeed(MessengerDrivers.Service, MessengerDrivers.Service.of(MessengerDrivers.make([driver]))),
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

const eventually = <A, E>(effect: Effect.Effect<A, E>, predicate: (value: A) => boolean, label: string, rounds = 400) =>
  Effect.gen(function* () {
    for (let round = 0; round < rounds; round++) {
      const value = yield* effect
      if (predicate(value)) return value
      yield* Effect.sleep(Duration.millis(25))
    }
    return yield* Effect.die(`timeout waiting for ${label}`)
  })

const stateOf = (status: ReadonlyMap<Messenger.AccountID, Messenger.AccountStatus>, id: Messenger.AccountID) =>
  status.get(id)?.state ?? "absent"

const settingsFor = (apiId: number) => ({ apiId: String(apiId), apiHash: "a".repeat(32) })

const inboundMessage = (chatID: string, messageID: string): UserMessage => ({
  chatID,
  chatKind: "dm",
  chatTitle: "Alice",
  messageID,
  senderID: "222",
  senderName: "Alice",
  outgoing: false,
  text: "hello",
  at: Date.now(),
})

const killLoop = (which: Case, error: unknown) => {
  const inbox = state.inbox.get(which)
  if (inbox === undefined) throw new Error(`no inbox for ${which}`)
  inbox.fail(error)
}

describe("Telegram user account: a dead update loop", () => {
  it.live("🔴 a dead loop ends the 'connected' claim; a healthy one is untouched; a transient one does not park", () =>
    Effect.gen(function* () {
      const store = yield* MessengerStore.Service
      const gateway = yield* MessengerGateway.Service

      const healthy = yield* store.createAccount({
        agentID: "nova",
        driverID: "telegram-user",
        label: "healthy",
        enabled: true,
        settings: settingsFor(1),
      })
      yield* gateway.reload()
      yield* eventually(gateway.status(), (map) => stateOf(map, healthy.id) === "connected", "healthy connected")
      state.inbox.get("healthy")?.push(inboundMessage("770", "m1"))
      yield* eventually(store.hasInbound(healthy.id, "770"), (seen) => seen === true, "healthy inbound recorded")
      yield* Effect.sleep(Duration.millis(300))
      expect(stateOf(yield* gateway.status(), healthy.id)).toBe("connected")

      const transient = yield* store.createAccount({
        agentID: "nova",
        driverID: "telegram-user",
        label: "transient",
        enabled: true,
        settings: settingsFor(2),
      })
      yield* gateway.reload()
      yield* eventually(gateway.status(), (map) => stateOf(map, transient.id) === "connected", "transient connected")
      const connectsBefore = state.connects.get("transient") ?? 0

      killLoop("transient", new Error("CONNECTION_NOT_INITED"))

      yield* eventually(gateway.status(), (map) => stateOf(map, transient.id) !== "connected", "transient dropped")
      yield* eventually(gateway.status(), (map) => stateOf(map, transient.id) === "connected", "transient recovered")
      expect(state.connects.get("transient") ?? 0).toBeGreaterThan(connectsBefore)
      expect(stateOf(yield* gateway.status(), transient.id)).not.toBe("challenge")

      const revoked = yield* store.createAccount({
        agentID: "nova",
        driverID: "telegram-user",
        label: "revoked",
        enabled: true,
        settings: settingsFor(3),
      })
      yield* gateway.reload()
      yield* eventually(gateway.status(), (map) => stateOf(map, revoked.id) === "connected", "revoked connected")
      state.revoked.add("revoked")
      killLoop("revoked", new Error("AUTH_KEY_UNREGISTERED"))

      const parked = yield* eventually(
        gateway.status(),
        (map) => stateOf(map, revoked.id) === "challenge",
        "revoked account parked",
      )
      const status = parked.get(revoked.id)
      expect(status?.state === "challenge" ? status.message : "NOT PARKED").toContain(REVOKED)
      expect(stateOf(parked, healthy.id)).toBe("connected")

      yield* store.removeAccount(healthy.id)
      yield* store.removeAccount(transient.id)
      yield* store.removeAccount(revoked.id)
      yield* gateway.reload()
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          state.revoked.clear()
          state.inbox.clear()
          state.connects.clear()
        }),
      ),
    ),
  )
})

describe("the adapter's push→pull inbox", () => {
  it.live("holds when empty, batches what arrived, and REJECTS once the update loop is gone", () =>
    Effect.gen(function* () {
      const inbox = TelegramUserMtcute.messageInbox()

      inbox.push(inboundMessage("1", "a"))
      inbox.push(inboundMessage("1", "b"))
      expect((yield* settled(inbox.pull())).map((message) => message.messageID)).toEqual(["a", "b"])

      const waiting = inbox.pull()
      inbox.fail(new Error("CONNECTION_NOT_INITED"))
      expect(String(yield* failure(waiting))).toContain("CONNECTION_NOT_INITED")

      expect(String(yield* failure(inbox.pull()))).toContain("CONNECTION_NOT_INITED")

      inbox.fail(new Error("AUTH_KEY_UNREGISTERED"))
      expect(String(yield* failure(inbox.pull()))).toContain("CONNECTION_NOT_INITED")
    }),
  )

  it.live("delivers what already arrived before reporting the death, and classifies a revoked session", () =>
    Effect.gen(function* () {
      const inbox = TelegramUserMtcute.messageInbox()
      inbox.push(inboundMessage("1", "a"))
      inbox.fail(new Error("AUTH_KEY_UNREGISTERED"))
      expect((yield* settled(inbox.pull())).map((message) => message.messageID)).toEqual(["a"])

      const error = yield* failure(inbox.pull())
      expect(error instanceof TelegramUserDriver.UserClientError && error.failure.kind).toBe("challenge")
    }),
  )

  it.live("caps callback backlog and reports overflow after preserving the buffered messages", () =>
    Effect.gen(function* () {
      const inbox = TelegramUserMtcute.messageInbox()
      for (let index = 0; index < 257; index++) inbox.push(inboundMessage("1", String(index)))

      const buffered = yield* settled(inbox.pull())
      expect(buffered).toHaveLength(256)
      expect(buffered[0]?.messageID).toBe("0")
      expect(buffered[255]?.messageID).toBe("255")
      expect(String(yield* failure(inbox.pull()))).toContain("backlog exceeded its limit")

      inbox.push(inboundMessage("1", "after-overflow"))
      expect(String(yield* failure(inbox.pull()))).toContain("backlog exceeded its limit")
    }),
  )
})
