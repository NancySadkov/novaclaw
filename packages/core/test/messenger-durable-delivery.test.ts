import { describe, expect } from "bun:test"
import nodePath from "node:path"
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
import { MessengerDrivers } from "@novaclaw/core/messenger/drivers"
import { MessengerGateway } from "@novaclaw/core/messenger/gateway"
import { MessengerPace } from "@novaclaw/core/messenger/pace"
import { MessengerStore } from "@novaclaw/core/messenger/store"
import { tmpdir } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"


const CAPS: Messenger.Capabilities = {
  listChats: "full",
  files: { up: true, down: true },
  edits: false,
  threads: false,
  moderation: { delete: false, ban: false, kick: false, mute: false, pin: false },
  format: "plain",
  maxChars: 1000,
}

const makeFakeDriver = () => {
  const state = {
    queue: undefined as Queue.Queue<MessengerDriver.InboundEvent, Cause.Done> | undefined,
    sent: [] as { chatID: string; text: string | undefined; fileName?: string }[],
    files: {} as Record<string, Uint8Array>,
  }
  const driver: MessengerDriver.Driver = {
    id: "fake",
    meta: { id: "fake", name: "Fake", icon: "chat", auth: "none", settings: [], capabilities: CAPS },
    capabilities: () => CAPS,
    connect: () =>
      Effect.gen(function* () {
        const queue = yield* Queue.unbounded<MessengerDriver.InboundEvent, Cause.Done>()
        state.queue = queue
        return {
          inbound: Stream.fromQueue(queue),
          send: (chatID, message) =>
            Effect.sync(() => {
              state.sent.push({
                chatID,
                text: message.text,
                ...(message.file === undefined ? {} : { fileName: message.file.name }),
              })
              return { messageID: "m" + state.sent.length }
            }),
          downloadFile: (ref) =>
            Effect.suspend(() => {
              const data = state.files[ref.id]
              return data === undefined
                ? Effect.fail(new MessengerDriver.FileError({ reason: "no such file" }))
                : Effect.succeed(data)
            }),
        } satisfies MessengerDriver.Connection
      }),
  }
  return { driver, state }
}

const fake = makeFakeDriver()

const prompts: { sessionID: string; text: string }[] = []
const sessionMock = Layer.mock(SessionV2.Service, {
  prompt: (input: { sessionID: string; prompt: { text: string } }) =>
    Effect.sync(() => {
      prompts.push({ sessionID: input.sessionID, text: input.prompt.text })
      return undefined as never
    }),
  list: () => Effect.succeed([] as never),
  get: (id: string) => Effect.succeed({ id, agent: "nova" } as never),
} as never)

const paceDelays: number[] = []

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
  [SessionV2.node, sessionMock],
  [
    MessengerPace.node,
    MessengerPace.layerWith({
      sleep: (ms: number) =>
        Effect.sync(() => {
          paceDelays.push(ms)
        }),
    }),
  ],
] satisfies LayerNode.Replacements

const graph = LayerNode.group([
  Database.node,
  EventV2.node,
  FSUtil.node,
  Global.node,
  MessengerStore.node,
  MessengerGateway.node,
])

const it = testEffect(AppNodeBuilder.build(graph, REPLACEMENTS))

const overFile = (file: string) =>
  Layer.fresh(AppNodeBuilder.build(graph, [...REPLACEMENTS, [Database.node, Database.layerFromPath(file)]]))

let seq = 0
const message = (
  chatID: string,
  opts?: { text?: string; title?: string; attachments?: MessengerDriver.FileRef[] },
) => ({
  kind: "message" as const,
  chat: { chatID, kind: "channel" as const, title: opts?.title ?? "Chat " + chatID },
  messageID: "msg-" + ++seq,
  sender: { id: "u1", name: "Someone", isSelf: false },
  text: opts?.text ?? "hello",
  ...(opts?.attachments === undefined ? {} : { attachments: opts.attachments }),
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

const online = (label: string, settings: Record<string, string> = {}) =>
  Effect.gen(function* () {
    const store = yield* MessengerStore.Service
    const gateway = yield* MessengerGateway.Service
    const account = yield* store.createAccount({ agentID: "nova", driverID: "fake", label, enabled: true, settings })
    yield* gateway.reload()
    yield* eventually(gateway.status(), (map) => map.get(account.id)?.state === "connected", `connected (${label})`)
    const queue = fake.state.queue
    if (queue === undefined) throw new Error("driver queue missing")
    return { store, gateway, account, queue }
  })

describe("messenger gateway — what it may claim to have done", () => {
  it.live("🔴 a moderation message still in the batch buffer is not recorded as delivered", () =>
    Effect.gen(function* () {
      const temp = yield* Effect.acquireRelease(
        Effect.promise(() => tmpdir()),
        (handle) => Effect.promise(() => handle[Symbol.asyncDispose]()),
      )
      const file = nodePath.join(temp.path, "audience-restart.db")
      const buffered: string[] = []
      let injected = ""
      let accountID = "" as Messenger.AccountID

      yield* Effect.gen(function* () {
        const { store, gateway, account, queue } = yield* online("audience-restart")
        accountID = account.id
        yield* store.createBinding({ accountID: account.id, chatID: "#news", sessionID: "ses_mod", trust: "audience" })
        yield* store.createBinding({ accountID: account.id, chatID: "#ops", sessionID: "ses_ops", trust: "operator" })
        const promptsBefore = prompts.length

        for (let index = 1; index <= 3; index++) {
          const event = message("#news", { text: `heckle ${index}`, title: `news ${index}` })
          buffered.push(event.messageID)
          yield* Queue.offer(queue, event)
        }
        yield* eventually(
          store.getChat(account.id, "#news").pipe(Effect.orElseSucceed(() => undefined)),
          (chat) => chat?.title === "news 3",
          "all three seen",
        )
        expect(prompts.slice(promptsBefore)).toEqual([])

        const delivered = message("#ops", { text: "deploy is green" })
        injected = delivered.messageID
        yield* Queue.offer(queue, delivered)
        yield* eventually(
          Effect.sync(() => prompts.slice(promptsBefore)),
          (seen) => seen.some((entry) => entry.sessionID === "ses_ops"),
          "bound chat injected",
        )
      }).pipe(Effect.scoped, Effect.provide(overFile(file)))

      yield* Effect.gen(function* () {
        const store = yield* MessengerStore.Service
        for (const messageID of buffered) {
          expect(yield* store.claimInbound({ accountID, chatID: "#news", messageID })).toBe("recovering")
        }
        expect(yield* store.claimInbound({ accountID, chatID: "#ops", messageID: injected })).toBe("delivered")
      }).pipe(Effect.scoped, Effect.provide(overFile(file)))
    }).pipe(Effect.scoped),
  )

  it.live("a batch that FLUSHES marks every message in it delivered — and only then", () =>
    Effect.gen(function* () {
      const { store, gateway, account, queue } = yield* online("audience-flush")
      yield* store.createBinding({ accountID: account.id, chatID: "#flush", sessionID: "ses_mod", trust: "audience" })
      const promptsBefore = prompts.length
      const ids: string[] = []
      for (let index = 1; index <= 20; index++) {
        const event = message("#flush", { text: `heckle ${index}`, title: `flush ${index}` })
        ids.push(event.messageID)
        yield* Queue.offer(queue, event)
      }
      yield* eventually(
        Effect.sync(() => prompts.slice(promptsBefore)),
        (seen) => seen.some((entry) => entry.sessionID === "ses_mod"),
        "batch flushed as one turn",
      )
      const claims = yield* eventually(
        Effect.forEach(ids, (messageID) => store.claimInbound({ accountID: account.id, chatID: "#flush", messageID })),
        (seen) => seen.every((claim) => claim === "delivered"),
        "every message in the flushed batch marked delivered",
      )
      expect(claims).toHaveLength(20)
      yield* store.removeAccount(account.id)
      yield* gateway.reload()
    }),
  )

  it.live("🔴 sendFile types at the ACCOUNT's speed, exactly as a text send does (#9(a))", () =>
    Effect.gen(function* () {
      const { store, gateway, account, queue } = yield* online("pace", { [MessengerPace.PACE_SETTING_KEY]: "3" })
      yield* Queue.offer(queue, message("pc1", { text: "can you send me the deck?" }))
      yield* eventually(store.hasInbound(account.id, "pc1"), (seen) => seen === true, "inbound claimed")

      const PACED = "report-v2.pdf "
      const textAt = paceDelays.length
      expect((yield* gateway.send({ accountID: account.id, chatID: "pc1", text: PACED })).kind).toBe("sent")
      const textDelay = paceDelays[textAt]

      const fileAt = paceDelays.length
      const sent = yield* gateway.sendFile({
        accountID: account.id,
        chatID: "pc1",
        file: { name: "report-v2.pdf", mime: "application/pdf", data: new Uint8Array([1, 2, 3]) },
      })
      expect(sent.kind).toBe("sent")
      const fileDelay = paceDelays[fileAt]

      expect(fileDelay).toBe(textDelay!)
      expect(textDelay).toBeGreaterThan(3_000)
      expect(textDelay).toBeLessThan(6_000)
      yield* store.removeAccount(account.id)
      yield* gateway.reload()
    }),
  )

  it.live("🔴 a message with three attachments downloads three; a message with one downloads one", () =>
    Effect.gen(function* () {
      const { store, gateway, account, queue } = yield* online("attachments")
      fake.state.files["a1"] = new TextEncoder().encode("first")
      fake.state.files["a2"] = new TextEncoder().encode("second")
      fake.state.files["a3"] = new TextEncoder().encode("third")

      const many = message("#gallery", {
        text: "three shots",
        attachments: [
          { id: "a1", name: "photo.jpg", mime: "image/jpeg" },
          { id: "a2", name: "photo.jpg", mime: "image/jpeg" },
          { id: "a3", name: "notes.txt", mime: "text/plain" },
        ],
      })
      yield* Queue.offer(queue, many)
      yield* eventually(store.hasInbound(account.id, "#gallery"), (seen) => seen === true, "gallery seen")

      const all = yield* gateway.attachment({
        accountID: account.id,
        chatID: "#gallery",
        messageID: many.messageID,
      })
      expect(all.ok).toBe(true)
      if (all.ok) {
        expect(all.files).toHaveLength(3)
        expect(all.files.map((file) => new TextDecoder().decode(file.data))).toEqual(["first", "second", "third"])
        expect(new Set(all.files.map((file) => file.name)).size).toBe(3)
        expect(all.failed).toEqual([])
      }

      const one = message("#gallery", { text: "just the one", attachments: [{ id: "a3", name: "notes.txt" }] })
      yield* Queue.offer(queue, one)
      const single = yield* eventually(
        gateway.attachment({ accountID: account.id, chatID: "#gallery", messageID: one.messageID }),
        (outcome) => outcome.ok,
        "single attachment indexed",
      )
      expect(single.ok).toBe(true)
      if (single.ok) {
        expect(single.files).toHaveLength(1)
        expect(single.files[0]!.name).toBe("notes.txt")
        expect(new TextDecoder().decode(single.files[0]!.data)).toBe("third")
      }
      yield* store.removeAccount(account.id)
      yield* gateway.reload()
    }),
  )
})
