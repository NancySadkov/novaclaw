import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import type { Messenger } from "@novaclaw/schema/messenger"
import { MessengerDrivers } from "@novaclaw/core/messenger/drivers"
import { ExternalDriverSource } from "@novaclaw/core/messenger/external-driver-source"
import { TelegramDriver } from "@novaclaw/core/messenger/driver/telegram"
import type { FetchLike } from "@novaclaw/core/messenger/driver/telegram"
import { TelegramUserDriver } from "@novaclaw/core/messenger/driver/telegram-user"
import type { UserClient, UserMessage } from "@novaclaw/core/messenger/driver/telegram-user"
import type { Connection, ConnectContext } from "@novaclaw/core/messenger/driver"
import { it } from "./lib/effect"


const promises = (caps: Messenger.Capabilities): readonly { flag: string; member: keyof Connection }[] => [
  ...Object.entries(caps.moderation)
    .filter(([, on]) => on === true)
    .map(([act]) => ({ flag: `moderation.${act}`, member: "moderate" as const })),
  ...(caps.files.down ? [{ flag: "files.down", member: "downloadFile" as const }] : []),
  ...(caps.listChats === "full" ? [{ flag: 'listChats: "full"', member: "listChats" as const }] : []),
]

const unkept = (caps: Messenger.Capabilities, connection: Connection): readonly string[] =>
  promises(caps)
    .filter((promise) => connection[promise.member] === undefined)
    .map((promise) => promise.flag)


const botApi = () => {
  const calls: { method: string; body: Record<string, unknown> }[] = []
  const fetchImpl: FetchLike = async (url, init) => {
    const method = url.split("/").pop() ?? ""
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    calls.push({ method, body })
    if (method === "getMe") return Response.json({ ok: true, result: { id: 999, is_bot: true, username: "NovaBot" } })
    if (method === "getUpdates") return new Promise<Response>(() => {})
    if (body["user_id"] === 4040) return Response.json({ ok: false, description: "not enough rights" })
    return Response.json({ ok: true, result: true })
  }
  return { fetchImpl, calls }
}

const BOT_ACCOUNT = {
  id: "msa_bot",
  driverID: "telegram",
  label: "bot",
  enabled: true,
  settings: {},
} as never as Messenger.AccountInfo

const ctxFor = (account: Messenger.AccountInfo, secret: string): ConnectContext => ({
  account,
  secret,
  cursor: { get: () => Effect.succeed(undefined), set: () => Effect.void },
})

const withBot = <A, E>(
  use: (connection: Connection, calls: ReturnType<typeof botApi>["calls"]) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const api = botApi()
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const connection = yield* TelegramDriver.make(api.fetchImpl).connect(ctxFor(BOT_ACCOUNT, "TOKEN"))
        return yield* use(connection, api.calls)
      }),
    )
  })

const moderationCalls = (calls: ReturnType<typeof botApi>["calls"]) =>
  calls.filter((call) => call.method !== "getMe" && call.method !== "getUpdates")


const TG_USER_ACCOUNT = {
  id: "msa_user",
  driverID: "telegram-user",
  label: "my telegram",
  enabled: true,
  settings: { apiId: "1234567", apiHash: "a".repeat(32) },
} as never as Messenger.AccountInfo

const idleClient = (): UserClient => ({
  me: async () => ({ id: "111", name: "Me" }),
  sendCode: async () => ({ phoneCodeHash: "h", via: "app" }),
  signIn: async () => undefined,
  checkPassword: async () => undefined,
  exportSession: async () => "session",
  pull: () => new Promise<readonly UserMessage[]>(() => {}),
  dialogs: async () => [],
  history: async () => [],
  sendText: async () => ({ messageID: "1" }),
  sendFile: async () => ({ messageID: "1" }),
  downloadFile: async () => new Uint8Array(),
  close: async () => undefined,
})


const registry = MessengerDrivers.layer.pipe(
  Layer.provide(
    Layer.succeed(ExternalDriverSource.Service, ExternalDriverSource.Service.of({ drivers: () => Effect.succeed([]) })),
  ),
)

describe("a driver's capability manifest and its Connection", () => {
  it.live("🔴 telegram (bot): every advertised moderation act is IMPLEMENTED and reaches the Bot API", () =>
    withBot((connection, calls) =>
      Effect.gen(function* () {
        expect(unkept(TelegramDriver.make(botApi().fetchImpl).capabilities(BOT_ACCOUNT), connection)).toEqual([])
        const moderate = connection.moderate
        if (moderate === undefined) throw new Error("telegram bot connection has no moderate")

        yield* moderate("-100777", { act: "delete", messageID: "42" })
        yield* moderate("-100777", { act: "pin", messageID: "42" })
        yield* moderate("-100777", { act: "ban", userID: "555" })
        yield* moderate("-100777", { act: "kick", userID: "556" })
        yield* moderate("-100777", { act: "mute", userID: "557", seconds: 120 })

        const issued = moderationCalls(calls)
        expect(issued.map((call) => call.method)).toEqual([
          "deleteMessage",
          "pinChatMessage",
          "banChatMember",
          "banChatMember",
          "unbanChatMember",
          "restrictChatMember",
        ])
        expect(issued[0]?.body).toMatchObject({ chat_id: -100777, message_id: 42 })
        expect(issued[4]?.body).toMatchObject({ user_id: 556, only_if_banned: true })
        expect(issued[2]?.body["until_date"]).toBeUndefined()
        expect(Number(issued[5]?.body["until_date"])).toBeGreaterThan(Math.floor(Date.now() / 1000))
      }),
    ),
  )

  it.live("a modifier Telegram cannot honour is REFUSED, never quietly widened", () =>
    withBot((connection, calls) =>
      Effect.gen(function* () {
        const moderate = connection.moderate
        if (moderate === undefined) throw new Error("telegram bot connection has no moderate")

        const purge = yield* Effect.flip(moderate("-100777", { act: "ban", userID: "555", purgeSeconds: 3600 }))
        expect(purge.reason).toContain("delete ALL")

        const tooLong = yield* Effect.flip(moderate("-100777", { act: "ban", userID: "555", durationDays: 1000 }))
        expect(tooLong.reason).toContain("permanent")

        expect(moderationCalls(calls)).toEqual([])

        yield* moderate("-100777", { act: "ban", userID: "555", durationDays: 7 })
        const banned = moderationCalls(calls)[0]
        expect(banned?.method).toBe("banChatMember")
        expect(Number(banned?.body["until_date"])).toBeGreaterThan(Math.floor(Date.now() / 1000) + 6 * 86_400)

        const locked = yield* Effect.flip(moderate("-100777", { act: "lock" }))
        expect(locked.reason).toContain("This driver doesn't lock")

        const refused = yield* Effect.flip(moderate("-100777", { act: "ban", userID: "4040" }))
        expect(refused.reason).toContain("not enough rights")
      }),
    ),
  )

  it.live("🔴 telegram-user (your account): the manifest claims nothing its Connection cannot do", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const driver = TelegramUserDriver.make(async () => idleClient())
        const connection = yield* driver.connect(ctxFor(TG_USER_ACCOUNT, "session-blob"))
        const caps = driver.capabilities(TG_USER_ACCOUNT)
        expect(unkept(caps, connection)).toEqual([])
        expect(Object.values(caps.moderation).some((flag) => flag === true)).toBe(false)
        expect(connection.moderate).toBeUndefined()
        expect(caps.listChats).toBe("full")
        expect(connection.listChats).toBeDefined()
        expect(connection.downloadFile).toBeDefined()
      }),
    ),
  )

  it.effect("every registered driver publishes ONE manifest: meta.capabilities === capabilities()", () =>
    Effect.gen(function* () {
      const drivers = yield* MessengerDrivers.Service
      const all = drivers.all()
      expect(all.length).toBeGreaterThan(4)
      for (const driver of all)
        expect({ id: driver.id, caps: driver.capabilities(TG_USER_ACCOUNT) }).toEqual({
          id: driver.id,
          caps: driver.meta.capabilities,
        })
    }).pipe(Effect.provide(registry)),
  )
})
