import { describe, expect, test } from "bun:test"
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
import { IrcDriver } from "@novaclaw/core/messenger/driver/irc"
import type { IrcSocket, IrcSocketFactory } from "@novaclaw/core/messenger/driver/irc"
import { MessengerDrivers } from "@novaclaw/core/messenger/drivers"
import { MessengerGateway } from "@novaclaw/core/messenger/gateway"
import { MessengerPace } from "@novaclaw/core/messenger/pace"
import { MessengerStore } from "@novaclaw/core/messenger/store"
import { testEffect } from "./lib/effect"



const CAPS: Messenger.Capabilities = {
  listChats: "none",
  files: { up: false, down: false },
  edits: false,
  threads: false,
  moderation: { delete: false, ban: false, kick: false, mute: false, pin: false },
  format: "plain",
  maxChars: 1000,
}

type Sent = { readonly accountID: string; readonly chatID: string; readonly text: string | undefined }

const makeFakeDriver = () => {
  const state = {
    queues: new Map<string, Queue.Queue<MessengerDriver.InboundEvent, Cause.Done>>(),
    sent: [] as Sent[],
  }
  const driver: MessengerDriver.Driver = {
    id: "fake",
    meta: { id: "fake", name: "Fake", icon: "chat", auth: "none", settings: [], capabilities: CAPS },
    capabilities: () => CAPS,
    connect: (ctx) =>
      Effect.gen(function* () {
        const queue = yield* Queue.unbounded<MessengerDriver.InboundEvent, Cause.Done>()
        state.queues.set(ctx.account.id, queue)
        return {
          inbound: Stream.fromQueue(queue),
          send: (chatID, message) =>
            Effect.sync(() => {
              state.sent.push({ accountID: ctx.account.id, chatID, text: message.text })
              return { messageID: "m" + state.sent.length }
            }),
          history: () => Effect.succeed([]),
        } satisfies MessengerDriver.Connection
      }),
  }
  return { driver, state }
}

const makeSessionMock = () => {
  const prompts: { sessionID: string; text: string }[] = []
  const layer = Layer.mock(SessionV2.Service, {
    prompt: (input: { sessionID: string; prompt: { text: string } }) =>
      Effect.sync(() => {
        prompts.push({ sessionID: input.sessionID, text: input.prompt.text })
        return undefined as never
      }),
    list: () => Effect.succeed([{ id: "ses_alpha", title: "Fix the login bug" }] as never),
    get: (sessionID: string) =>
      Effect.suspend(() =>
        sessionID === "ses_alpha"
          ? Effect.succeed({ id: "ses_alpha", title: "Fix the login bug", location: { directory: "." } } as never)
          : Effect.fail({ _tag: "Session.NotFoundError" } as never),
      ),
    revert: {
      stage: () => Effect.die("account-safety: revert.stage is not part of this test"),
      clear: () => Effect.die("account-safety: revert.clear is not part of this test"),
      commit: () => Effect.die("account-safety: revert.commit is not part of this test"),
    } as never,
  })
  return { prompts, layer }
}

const fake = makeFakeDriver()
const session = makeSessionMock()

const PACE_STEP_MS = 25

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
  [SessionV2.node, session.layer],
  [
    MessengerPace.node,
    MessengerPace.layerWith({
      sleep: (ms: number) => (ms === 0 ? Effect.void : Effect.sleep(Duration.millis(PACE_STEP_MS))),
    }),
  ],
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
const message = (
  chatID: string,
  opts: { text: string; sender?: string; kind?: Messenger.ChatKind },
): MessengerDriver.InboundEvent => ({
  kind: "message",
  chat: { chatID, kind: opts.kind ?? "dm", title: "Chat " + chatID },
  messageID: "msg-" + ++seq,
  sender: { id: opts.sender ?? "u1", name: "Somebody", isSelf: false },
  text: opts.text,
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

const online = (...labels: readonly string[]) =>
  Effect.gen(function* () {
    const store = yield* MessengerStore.Service
    const gateway = yield* MessengerGateway.Service
    const accounts: Messenger.AccountInfo[] = []
    for (const label of labels)
      accounts.push(
        yield* store.createAccount({ agentID: "nova", driverID: "fake", label, enabled: true, settings: {} }),
      )
    yield* gateway.reload()
    yield* eventually(
      gateway.status(),
      (map) => accounts.every((account) => map.get(account.id)?.state === "connected"),
      `${labels.join(" + ")} connected`,
    )
    return {
      store,
      gateway,
      accounts: accounts.map((account) => {
        const queue = fake.state.queues.get(account.id)
        if (queue === undefined) throw new Error(`no queue for ${account.label}`)
        return { account, queue }
      }),
    }
  })


const makeFakeSocket = () => {
  let current: { push: (...lines: string[]) => void } | undefined
  const factory: IrcSocketFactory = async () => {
    let pending: string[] = []
    let waiter: ((lines: readonly string[]) => void) | undefined
    const push = (...lines: string[]) => {
      pending.push(...lines)
      if (waiter !== undefined) {
        const resolve = waiter
        waiter = undefined
        const batch = pending
        pending = []
        resolve(batch)
      }
    }
    current = { push }
    const socket: IrcSocket = {
      send: async (line) => {
        if (line.startsWith("USER ")) push(":server 001 nova :Welcome")
      },
      lines: () =>
        new Promise((resolve) => {
          if (pending.length > 0) {
            const batch = pending
            pending = []
            resolve(batch)
            return
          }
          waiter = resolve
        }),
      close: async () => {},
    }
    return socket
  }
  return { factory, push: (...lines: string[]) => current?.push(...lines) }
}

const IRC_SETTINGS = { host: "irc.example.net", port: "6697", nick: "nova", channels: "#support" }

const ircAccount = { id: "msa_probe", driverID: "irc", label: "irc", enabled: true, settings: IRC_SETTINGS }

const ircSession = (factory: IrcSocketFactory, push: (...lines: string[]) => void, lines: string[], count: number) =>
  Effect.scoped(
    Effect.gen(function* () {
      const connection = yield* IrcDriver.make(factory).connect({
        account: ircAccount as never as Messenger.AccountInfo,
        secret: undefined,
        cursor: { get: () => Effect.succeed(undefined), set: () => Effect.void },
      })
      push(...lines)
      const ids: string[] = []
      yield* connection.inbound.pipe(
        Stream.take(count),
        Stream.runForEach((event) =>
          Effect.sync(() => {
            if (event.kind === "message" || event.kind === "edited" || event.kind === "deleted")
              ids.push(event.messageID)
          }),
        ),
      )
      return ids
    }),
  )

describe("messenger account safety — the IRC message id", () => {
  it.live("🔴 an id derived from the LINE survives a reconnect; a per-connection counter does not", () =>
    Effect.gen(function* () {
      const store = yield* MessengerStore.Service
      const account = yield* store.createAccount({
        agentID: "nova",
        driverID: "irc",
        label: "irc-ids",
        enabled: false,
        settings: {},
      })
      const { factory, push } = makeFakeSocket()
      const claim = (messageID: string) => store.claimInbound({ accountID: account.id, chatID: "#support", messageID })
      const routed = (messageID: string) =>
        store.markInboundRouted({ accountID: account.id, chatID: "#support", messageID, at: Date.now() })

      const before = yield* ircSession(
        factory,
        push,
        [":alice!u@h PRIVMSG #support :the printer is on fire", ":bob!u@h PRIVMSG #support :again?"],
        2,
      )
      expect(before).toHaveLength(2)
      for (const id of before) {
        expect(yield* claim(id)).toBe("fresh")
        yield* routed(id)
      }

      expect(yield* claim(before[0]!)).toBe("delivered")

      const after = yield* ircSession(
        factory,
        push,
        [":carol!u@h PRIVMSG #support :is anyone there", ":dave!u@h PRIVMSG #support :hello?"],
        2,
      )
      expect(after).toHaveLength(2)
      for (const id of after) expect(yield* claim(id)).toBe("fresh")
      expect(after.filter((id) => before.includes(id))).toEqual([])
      expect(new Set([...before, ...after]).size).toBe(4)
    }),
  )

  test("the id is provider-issued when IRCv3 offers one, and content-addressed when it does not", () => {
    const line = IrcDriver.parseLine(":alice!u@h PRIVMSG #support :hello there")!
    expect(IrcDriver.messageIDOf(line, 1_000)).toBe(IrcDriver.messageIDOf(line, 1_000))
    expect(IrcDriver.messageIDOf(line, 1_000)).not.toBe(IrcDriver.messageIDOf(line, 1_001))
    const other = IrcDriver.parseLine(":bob!u@h PRIVMSG #support :hello there")!
    const reworded = IrcDriver.parseLine(":alice!u@h PRIVMSG #support :hello there!")!
    expect(IrcDriver.messageIDOf(other, 1_000)).not.toBe(IrcDriver.messageIDOf(line, 1_000))
    expect(IrcDriver.messageIDOf(reworded, 1_000)).not.toBe(IrcDriver.messageIDOf(line, 1_000))

    const tagged = IrcDriver.parseLine("@time=2026-08-31T10:00:00.000Z;msgid=abc123 :alice!u@h PRIVMSG #support :hi")
    expect(tagged?.command).toBe("PRIVMSG")
    expect(tagged?.params).toEqual(["#support", "hi"])
    expect(tagged?.tags).toEqual({ time: "2026-08-31T10:00:00.000Z", msgid: "abc123" })
    expect(IrcDriver.messageIDOf(tagged!, 1_000)).toBe("abc123")
    expect(IrcDriver.messageIDOf(tagged!, 9_999)).toBe("abc123")
    expect(line.tags).toBeUndefined()
  })
})


describe("messenger account safety — commands under the traffic rules", () => {
  const FLOOD = 40

  it.live("🔴 a stranger looping a command gets NOTHING, and another account keeps its voice", () =>
    Effect.gen(function* () {
      const { store, gateway, accounts } = yield* online("victim", "bystander")
      const victim = accounts[0]!
      const bystander = accounts[1]!
      yield* store.upsertContact({
        accountID: bystander.account.id,
        senderID: "owner",
        name: "Nancy",
        trust: "operator",
        pairedAt: Date.now(),
      })
      const sentBefore = fake.state.sent.length

      for (let i = 0; i < FLOOD; i++) {
        yield* Queue.offer(victim.queue, message("stranger-chat", { text: "/help", sender: "stranger" }))
      }
      const asked = Date.now()
      yield* Queue.offer(bystander.queue, message("owner-chat", { text: "/help", sender: "owner" }))

      yield* eventually(
        Effect.sync(() => fake.state.sent.slice(sentBefore)),
        (sent) => sent.some((s) => s.accountID === bystander.account.id),
        "the bystander account was answered",
      )
      const waited = Date.now() - asked

      const sent = fake.state.sent.slice(sentBefore)
      expect(sent.filter((s) => s.accountID === victim.account.id)).toEqual([])
      expect(sent[0]?.accountID).toBe(bystander.account.id)
      expect(waited).toBeLessThanOrEqual((FLOOD * PACE_STEP_MS) / 3)

      yield* store.removeAccount(victim.account.id)
      yield* store.removeAccount(bystander.account.id)
      yield* gateway.reload()
    }),
  )

  it.live("a stranger looping a BAD pairing code is answered once, not once per attempt", () =>
    Effect.gen(function* () {
      const { store, gateway, accounts } = yield* online("pairing")
      const { account, queue } = accounts[0]!
      const sentBefore = fake.state.sent.length

      for (let i = 0; i < FLOOD; i++) {
        yield* Queue.offer(queue, message("probe-chat", { text: "/pair not-a-real-code", sender: "stranger" }))
      }
      yield* eventually(
        Effect.sync(() => fake.state.sent.slice(sentBefore)),
        (sent) => sent.some((s) => s.text?.includes("invalid or expired") ?? false),
        "the one pairing refusal",
      )
      yield* Effect.sleep(Duration.millis(200))

      const sent = fake.state.sent.slice(sentBefore).filter((s) => s.accountID === account.id)
      expect(sent.map((s) => s.text)).toEqual([
        "That pairing code is invalid or expired. Mint a fresh one in Officer Settings → Messengers.",
      ])
      expect(yield* store.getContact(account.id, "stranger")).toBeUndefined()

      yield* store.removeAccount(account.id)
      yield* gateway.reload()
    }),
  )

  it.live("🔴 an operator's own command stream is capped like any other traffic (§7.6)", () =>
    Effect.gen(function* () {
      const { store, gateway, accounts } = yield* online("cap")
      const { account, queue } = accounts[0]!
      yield* store.upsertContact({
        accountID: account.id,
        senderID: "owner",
        name: "Nancy",
        trust: "operator",
        pairedAt: Date.now(),
      })
      const sentBefore = fake.state.sent.length

      for (let i = 0; i < FLOOD; i++) {
        yield* Queue.offer(queue, message("op-chat", { text: "/help", sender: "owner" }))
      }
      yield* eventually(
        Effect.sync(() => fake.state.sent.slice(sentBefore)),
        (sent) => sent.some((s) => s.text?.includes("faster than I can keep up") ?? false),
        "the slow-down reply",
      )
      yield* Effect.sleep(Duration.millis(200))

      const sent = fake.state.sent.slice(sentBefore).filter((s) => s.accountID === account.id)
      const helps = sent.filter((s) => s.text?.includes("faster than I can keep up") !== true)
      const warnings = sent.filter((s) => s.text?.includes("faster than I can keep up") === true)
      expect(helps.length).toBeLessThan(FLOOD)
      expect(helps.length).toBeGreaterThan(0)
      expect(warnings).toHaveLength(1)

      yield* store.removeAccount(account.id)
      yield* gateway.reload()
    }),
  )
})
