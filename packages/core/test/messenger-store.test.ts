import { describe, expect } from "bun:test"
import { Effect } from "effect"
import * as TestConsole from "effect/testing/TestConsole"
import { Messenger } from "@novaclaw/schema/messenger"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { FSUtil } from "@novaclaw/core/fs-util"
import { MessengerStore } from "@novaclaw/core/messenger/store"
import { MessengerInboundTable } from "@novaclaw/core/messenger/sql"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { testEffect } from "./lib/effect"


const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, MessengerStore.node, FSUtil.node])))

describe("MessengerStore", () => {
  it.effect("🔴 an inbound message is claimed once — replay is `delivered`, a crash leaves `recovering`", () =>
    Effect.gen(function* () {
      const store = yield* MessengerStore.Service
      const account = yield* store.createAccount({
        agentID: "nova",
        driverID: "fake",
        label: "ledger",
        enabled: true,
        settings: {},
      })
      const key = { accountID: account.id, chatID: "c1", messageID: "m1" }

      expect(yield* store.hasInbound(account.id, "c1")).toBe(false)
      expect(yield* store.claimInbound(key)).toBe("fresh")
      expect(yield* store.hasInbound(account.id, "c1")).toBe(true)

      expect(yield* store.claimInbound(key)).toBe("recovering")

      yield* store.markInboundRouted({ ...key, at: 1_000 })

      expect(yield* store.claimInbound(key)).toBe("delivered")

      expect(yield* store.claimInbound({ ...key, messageID: "m2" })).toBe("fresh")
      expect(yield* store.claimInbound({ ...key, chatID: "c2" })).toBe("fresh")
    }),
  )

  it.effect("routed inbound retention removes superseded history but preserves recovery and chat evidence", () =>
    Effect.gen(function* () {
      const store = yield* MessengerStore.Service
      const { db } = yield* Database.Service
      const account = yield* store.createAccount({
        agentID: "nova",
        driverID: "fake",
        label: "retention",
        enabled: true,
        settings: {},
      })
      const now = 100 * 24 * 60 * 60_000
      const retention = 30 * 24 * 60 * 60_000
      const old = now - retention - 1
      yield* db
        .insert(MessengerInboundTable)
        .values([
          { account_id: account.id, chat_id: "busy", message_id: "old", time_routed: old },
          { account_id: account.id, chat_id: "busy", message_id: "new", time_routed: now - 1 },
          { account_id: account.id, chat_id: "only", message_id: "sole", time_routed: old },
          { account_id: account.id, chat_id: "recover", message_id: "pending", time_routed: null },
        ])
        .run()
        .pipe(Effect.orDie)

      yield* MessengerStore.pruneRoutedInbound(db, now, retention)
      const rows = yield* db
        .select({ chatID: MessengerInboundTable.chat_id, messageID: MessengerInboundTable.message_id })
        .from(MessengerInboundTable)
        .all()
        .pipe(Effect.orDie)
      expect(rows).toEqual([
        { chatID: "busy", messageID: "new" },
        { chatID: "only", messageID: "sole" },
        { chatID: "recover", messageID: "pending" },
      ])
      expect(yield* store.hasInbound(account.id, "only")).toBe(true)
      expect(yield* store.claimInbound({ accountID: account.id, chatID: "recover", messageID: "pending" })).toBe(
        "recovering",
      )
    }),
  )

  it.effect("history keeps both directions, knows a sender only by what passed, and trims each chat to its newest lines", () =>
    Effect.gen(function* () {
      const store = yield* MessengerStore.Service
      const account = yield* store.createAccount({ agentID: "nova", driverID: "fake", label: "history", enabled: true, settings: {} })
      const stranger = { accountID: account.id, chatID: "dm-9", senderID: "u9", direct: true }
      expect(yield* store.hasHistory(stranger)).toBe(false)

      const first = { accountID: account.id, chatID: "dm-9", messageID: "m1", senderID: "u9", author: "Jason", direction: "in" as const, text: "hi", at: 1_000 }
      yield* store.recordMessage(first)
      yield* store.recordMessage(first)
      expect(yield* store.hasHistory({ ...stranger, messageID: "m1" })).toBe(false)
      expect(yield* store.hasHistory(stranger)).toBe(true)
      expect(yield* store.hasHistory({ ...stranger, senderID: "u10", direct: false })).toBe(false)

      yield* store.recordMessage({ accountID: account.id, chatID: "dm-9", direction: "out", text: "who is this?", at: 2_000 })
      expect(yield* store.hasHistory({ ...stranger, senderID: "u10" })).toBe(true)
      const lines = yield* store.history({ accountID: account.id, chatID: "dm-9", limit: 10 })
      expect(lines.map((line) => [line.direction, line.author, line.text])).toEqual([
        ["in", "Jason", "hi"],
        ["out", undefined, "who is this?"],
      ])

      for (let index = 0; index < MessengerStore.HISTORY_KEPT + 5; index++)
        yield* store.recordMessage({ accountID: account.id, chatID: "group-1", senderID: `s${index}`, author: "x", direction: "in", text: `line ${index}`, at: 10_000 + index })
      const kept = yield* store.history({ accountID: account.id, chatID: "group-1", limit: MessengerStore.HISTORY_KEPT + 50 })
      expect(kept).toHaveLength(MessengerStore.HISTORY_KEPT)
      expect(kept[0]?.text).toBe("line 5")
      expect(kept.at(-1)?.text).toBe(`line ${MessengerStore.HISTORY_KEPT + 4}`)
      expect(yield* store.history({ accountID: account.id, chatID: "dm-9", limit: 10 })).toHaveLength(2)
    }),
  )

  it.effect("accounts round-trip, patch, and list", () =>
    Effect.gen(function* () {
      const store = yield* MessengerStore.Service
      const account = yield* store.createAccount({
        agentID: "nova",
        driverID: "telegram",
        label: "Nova bot",
        enabled: true,
        settings: { probe: "yes" },
      })
      expect(account.id.startsWith("msa_")).toBe(true)
      expect(account.credentialID).toBeUndefined()

      const loaded = yield* store.getAccount(account.id)
      expect(loaded).toEqual(account)

      yield* store.updateAccount(account.id, { label: "Renamed", enabled: false })
      const renamed = yield* store.getAccount(account.id)
      expect(renamed?.label).toBe("Renamed")
      expect(renamed?.enabled).toBe(false)
      expect(renamed?.settings).toEqual({ probe: "yes" })

      expect((yield* store.listAccounts()).map((entry) => entry.id)).toContain(account.id)
      yield* store.removeAccount(account.id)
      expect(yield* store.getAccount(account.id)).toBeUndefined()
    }),
  )

  it.effect("seen-chat cache upserts (title/kind refresh, last_seen advances) and sorts newest-first", () =>
    Effect.gen(function* () {
      const store = yield* MessengerStore.Service
      const account = yield* store.createAccount({
        agentID: "nova",
        driverID: "telegram",
        label: "t",
        enabled: true,
        settings: {},
      })
      yield* store.seenChat({ accountID: account.id, chatID: "42", kind: "dm", title: "Nancy", at: 100 })
      yield* store.seenChat({ accountID: account.id, chatID: "77", kind: "group", title: "Support", at: 300 })
      yield* store.seenChat({ accountID: account.id, chatID: "42", kind: "dm", title: "Nancy L", at: 200 })

      const chats = yield* store.listChats(account.id)
      expect(chats.map((chat) => chat.chatID)).toEqual(["77", "42"])
      expect(chats[1]?.title).toBe("Nancy L")
      expect(chats[1]?.lastSeen).toBe(200)

      expect(yield* store.hasInbound(account.id, "42")).toBe(false)
      expect(yield* store.hasInbound(account.id, "never-heard-of")).toBe(false)
    }),
  )

  it.effect("one session per chat: the second bind fails typed, naming the holder", () =>
    Effect.gen(function* () {
      const store = yield* MessengerStore.Service
      const account = yield* store.createAccount({
        agentID: "nova",
        driverID: "telegram",
        label: "t",
        enabled: true,
        settings: {},
      })
      const binding = yield* store.createBinding({
        accountID: account.id,
        chatID: "42",
        sessionID: "ses_alpha",
        trust: "operator",
      })
      expect(binding.id.startsWith("msb_")).toBe(true)
      expect(binding.status).toBe("active")

      const second = yield* store
        .createBinding({ accountID: account.id, chatID: "42", sessionID: "ses_beta", trust: "client" })
        .pipe(Effect.flip)
      expect(second._tag).toBe("MessengerStore.ChatAlreadyBound")
      expect(second.sessionID).toBe("ses_alpha")

      const other = yield* store.createBinding({
        accountID: account.id,
        chatID: "77",
        sessionID: "ses_alpha",
        trust: "audience",
      })
      expect((yield* store.bindingsForSession("ses_alpha")).map((entry) => entry.chatID).sort()).toEqual(["42", "77"])

      yield* store.setBindingStatus(other.id, "paused")
      expect((yield* store.bindingForChat(account.id, "77"))?.status).toBe("paused")

      yield* store.removeBinding(binding.id)
      expect(yield* store.bindingForChat(account.id, "42")).toBeUndefined()
    }),
  )

  it.effect("contacts upsert by (account, sender) and pairing state round-trips", () =>
    Effect.gen(function* () {
      const store = yield* MessengerStore.Service
      const account = yield* store.createAccount({
        agentID: "nova",
        driverID: "irc",
        label: "t",
        enabled: true,
        settings: {},
      })
      yield* store.upsertContact({
        accountID: account.id,
        senderID: "u1",
        name: "Stranger",
        trust: "client",
        pairedAt: undefined,
      })
      yield* store.upsertContact({
        accountID: account.id,
        senderID: "u1",
        name: "Nancy",
        trust: "operator",
        pairedAt: 500,
      })

      const contact = yield* store.getContact(account.id, "u1")
      expect(contact).toEqual({
        accountID: account.id,
        senderID: "u1",
        name: "Nancy",
        trust: "operator",
        pairedAt: 500,
      })
      expect(yield* store.listContacts(account.id)).toHaveLength(1)

      yield* store.removeContact(account.id, "u1")
      expect(yield* store.getContact(account.id, "u1")).toBeUndefined()
    }),
  )

  it.effect("cursors upsert whole-value and read back", () =>
    Effect.gen(function* () {
      const store = yield* MessengerStore.Service
      const account = yield* store.createAccount({
        agentID: "nova",
        driverID: "telegram",
        label: "t",
        enabled: true,
        settings: {},
      })
      expect(yield* store.getCursor(account.id)).toBeUndefined()
      yield* store.setCursor(account.id, { offset: 12 })
      yield* store.setCursor(account.id, { offset: 99 })
      expect(yield* store.getCursor(account.id)).toEqual({ offset: 99 })
    }),
  )

  it.effect("bindingsForSession reports the fault typed — it never answers `[]` for a read it could not do", () =>
    Effect.gen(function* () {
      const store = yield* MessengerStore.Service
      const { db } = yield* Database.Service
      const account = yield* store.createAccount({
        agentID: "nova",
        driverID: "telegram",
        label: "t",
        enabled: true,
        settings: {},
      })
      yield* store.createBinding({ accountID: account.id, chatID: "1", sessionID: "ses_guard", trust: "client" })
      expect((yield* store.bindingsForSession("ses_guard")).map((entry) => entry.chatID)).toEqual(["1"])

      yield* db.run("DROP TABLE messenger_binding")

      const failure = yield* store.bindingsForSession("ses_guard").pipe(Effect.flip)
      expect(failure._tag).toBe("MessengerStore.Unavailable")
      expect(failure.read).toBe("bindingsForSession(ses_guard)")
      expect(failure.detail).toContain("messenger_binding")

      const logged = (yield* TestConsole.logLines).map((line) => JSON.stringify(line)).join("\n")
      expect(logged).toContain("messenger.store.read.failed")
      expect(logged).toContain('"messenger.operation":"bindingsForSession(ses_guard)"')
      expect(logged).toContain("messenger_binding")
    }),
  )

  it.effect("…and the fail-closed-to-empty consumers still get their empty, unchanged", () =>
    Effect.gen(function* () {
      const store = yield* MessengerStore.Service
      const { db } = yield* Database.Service
      const account = yield* store.createAccount({
        agentID: "nova",
        driverID: "telegram",
        label: "t",
        enabled: true,
        settings: {},
      })
      yield* store.createBinding({ accountID: account.id, chatID: "1", sessionID: "ses_relay", trust: "client" })
      yield* db.run("DROP TABLE messenger_binding")

      const bound = yield* store.bindingsForSession("ses_relay").pipe(Effect.orElseSucceed(() => []))
      expect(bound).toEqual([])
    }),
  )

  it.effect("listAccounts, hasInbound and bindingForChat fail typed — none of them invents an answer", () =>
    Effect.gen(function* () {
      const store = yield* MessengerStore.Service
      const { db } = yield* Database.Service
      const account = yield* store.createAccount({
        agentID: "nova",
        driverID: "telegram",
        label: "t",
        enabled: true,
        settings: {},
      })
      yield* store.seenChat({ accountID: account.id, chatID: "9", kind: "dm", title: "Nancy", at: 1 })
      yield* store.claimInbound({ accountID: account.id, chatID: "9", messageID: "msg-9" })
      yield* store.createBinding({ accountID: account.id, chatID: "9", sessionID: "ses_dead", trust: "client" })

      expect((yield* store.listAccounts()).map((entry) => entry.id)).toContain(account.id)
      expect(yield* store.hasInbound(account.id, "9")).toBe(true)
      expect((yield* store.bindingForChat(account.id, "9"))?.sessionID).toBe(SessionSchema.ID.make("ses_dead"))

      yield* db.run("DROP TABLE messenger_account")
      yield* db.run("DROP TABLE messenger_inbound")
      yield* db.run("DROP TABLE messenger_binding")

      const accounts = yield* store.listAccounts().pipe(Effect.flip)
      expect(accounts._tag).toBe("MessengerStore.Unavailable")
      expect(accounts.read).toBe("listAccounts()")
      expect(accounts.detail).toContain("messenger_account")

      const chat = yield* store.hasInbound(account.id, "9").pipe(Effect.flip)
      expect(chat._tag).toBe("MessengerStore.Unavailable")
      expect(chat.read).toBe(`hasInbound(${account.id}, 9)`)
      expect(chat.detail).toContain("messenger_inbound")

      const binding = yield* store.bindingForChat(account.id, "9").pipe(Effect.flip)
      expect(binding._tag).toBe("MessengerStore.Unavailable")
      expect(binding.read).toBe(`bindingForChat(${account.id}, 9)`)
      expect(binding.detail).toContain("messenger_binding")

      const logged = (yield* TestConsole.logLines).map((line) => JSON.stringify(line)).join("\n")
      expect(logged).toContain("messenger.store.read.failed")
      expect(logged).toContain('"messenger.operation":"listAccounts()"')
      expect(logged).toContain('"messenger.operation":"hasInbound(')
      expect(logged).toContain('"messenger.operation":"bindingForChat(')
    }),
  )

  it.effect("attempted() reports whether the read happened, and carries no answer when it did not", () =>
    Effect.gen(function* () {
      const store = yield* MessengerStore.Service
      const { db } = yield* Database.Service
      yield* store.createAccount({ agentID: "nova", driverID: "telegram", label: "t", enabled: true, settings: {} })

      const before = yield* MessengerStore.attempted(store.listAccounts())
      expect(before.read).toBe(true)
      expect(before.value).toHaveLength(1)

      yield* db.run("DROP TABLE messenger_account")
      const after = yield* MessengerStore.attempted(store.listAccounts())
      expect(after.read).toBe(false)
      expect(after.value).toBeUndefined()
    }),
  )

  it.effect("removing an account cascades chats, contacts, bindings, and cursor", () =>
    Effect.gen(function* () {
      const store = yield* MessengerStore.Service
      const account = yield* store.createAccount({
        agentID: "nova",
        driverID: "telegram",
        label: "t",
        enabled: true,
        settings: {},
      })
      yield* store.seenChat({ accountID: account.id, chatID: "1", kind: "dm", title: "x", at: 1 })
      yield* store.claimInbound({ accountID: account.id, chatID: "1", messageID: "m1" })
      yield* store.upsertContact({
        accountID: account.id,
        senderID: "u",
        name: "x",
        trust: "client",
        pairedAt: undefined,
      })
      yield* store.createBinding({ accountID: account.id, chatID: "1", sessionID: "ses_x", trust: "client" })
      yield* store.setCursor(account.id, 5)

      yield* store.removeAccount(account.id)
      expect(yield* store.listChats(account.id)).toEqual([])
      expect(yield* store.hasInbound(account.id, "1")).toBe(false)
      expect(yield* store.listContacts(account.id)).toEqual([])
      expect(yield* store.bindingsForAccount(account.id)).toEqual([])
      expect(yield* store.getCursor(account.id)).toBeUndefined()
      expect(yield* store.getAccount(account.id)).toBeUndefined()
    }),
  )
})

const _trustCheck: readonly Messenger.Trust[] = ["operator", "client", "audience"]
void _trustCheck
