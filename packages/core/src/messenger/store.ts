export * as MessengerStore from "./store"

import { and, desc, eq, lt, or, sql } from "drizzle-orm"
import { Cause, Context, Effect, Layer, Schema } from "effect"
import { Messenger } from "@novaclaw/schema/messenger"
import { Database } from "../database/database"
import { makeGlobalNode } from "../effect/app-node"
import { Log } from "@novaclaw/schema/log"
import { LogSettings } from "../observability/log-settings"
import {
  MessengerAccountTable,
  MessengerBindingTable,
  MessengerChatTable,
  MessengerInboundTable,
  MessengerContactTable,
  MessengerCursorTable,
  MessengerInitiationTable,
  MessengerMessageTable,
} from "./sql"

type Db = Database.Interface["db"]


export class ChatAlreadyBoundError extends Schema.TaggedErrorClass<ChatAlreadyBoundError>()(
  "MessengerStore.ChatAlreadyBound",
  { sessionID: Schema.String },
) {}

export class UnavailableError extends Schema.TaggedErrorClass<UnavailableError>()("MessengerStore.Unavailable", {
  read: Schema.String,
  detail: Schema.String,
}) {}

export interface ContactInfo {
  readonly accountID: Messenger.AccountID
  readonly senderID: string
  readonly name: string
  readonly trust: Messenger.ContactTrust
  readonly pairedAt: number | undefined
}

export interface HistoryLine {
  readonly accountID: Messenger.AccountID
  readonly chatID: string
  readonly messageID?: string
  readonly senderID?: string
  readonly author?: string
  readonly direction: "in" | "out"
  readonly text: string
  readonly at: number
}

export interface Correspondent {
  readonly accountID: Messenger.AccountID
  readonly chatID: string
  readonly senderID: string
  readonly direct: boolean
  readonly messageID?: string
}

export const HISTORY_KEPT = 500

export interface AccountInput {
  readonly agentID: string
  readonly driverID: string
  readonly label: string
  readonly enabled: boolean
  readonly credentialID?: string
  readonly settings: Record<string, string>
}

export interface AccountPatch {
  readonly label?: string
  readonly enabled?: boolean
  readonly credentialID?: string | null
  readonly settings?: Record<string, string>
}

export interface Interface {
  readonly listAccounts: () => Effect.Effect<Messenger.AccountInfo[], UnavailableError>
  readonly getAccount: (id: Messenger.AccountID) => Effect.Effect<Messenger.AccountInfo | undefined>
  readonly createAccount: (input: AccountInput) => Effect.Effect<Messenger.AccountInfo>
  readonly updateAccount: (id: Messenger.AccountID, patch: AccountPatch) => Effect.Effect<void>
  readonly removeAccount: (id: Messenger.AccountID) => Effect.Effect<void>

  readonly seenChat: (input: {
    readonly accountID: Messenger.AccountID
    readonly chatID: string
    readonly kind: Messenger.ChatKind
    readonly title: string
    readonly at: number
    readonly proposedAccess?: Messenger.SourceAccess
  }) => Effect.Effect<void>
  readonly claimInbound: (input: {
    readonly accountID: Messenger.AccountID
    readonly chatID: string
    readonly messageID: string
  }) => Effect.Effect<"fresh" | "recovering" | "delivered">
  readonly markInboundRouted: (input: {
    readonly accountID: Messenger.AccountID
    readonly chatID: string
    readonly messageID: string
    readonly at: number
  }) => Effect.Effect<void>
  readonly listChats: (accountID: Messenger.AccountID) => Effect.Effect<Messenger.ChatInfo[]>
  readonly getChat: (
    accountID: Messenger.AccountID,
    chatID: string,
  ) => Effect.Effect<Messenger.ChatInfo | undefined, UnavailableError>
  readonly declareChatAccess: (input: {
    readonly accountID: Messenger.AccountID
    readonly chatID: string
    readonly access: Messenger.SourceAccess | undefined
  }) => Effect.Effect<boolean>
  readonly hasInbound: (accountID: Messenger.AccountID, chatID: string) => Effect.Effect<boolean, UnavailableError>

  readonly upsertContact: (contact: ContactInfo) => Effect.Effect<void>
  readonly getContact: (accountID: Messenger.AccountID, senderID: string) => Effect.Effect<ContactInfo | undefined>
  readonly listContacts: (accountID: Messenger.AccountID) => Effect.Effect<ContactInfo[]>
  readonly removeContact: (accountID: Messenger.AccountID, senderID: string) => Effect.Effect<void>

  readonly createBinding: (input: {
    readonly accountID: Messenger.AccountID
    readonly chatID: string
    readonly sessionID: string
    readonly trust: Messenger.Trust
  }) => Effect.Effect<Messenger.BindingInfo, ChatAlreadyBoundError>
  readonly bindingForChat: (
    accountID: Messenger.AccountID,
    chatID: string,
  ) => Effect.Effect<Messenger.BindingInfo | undefined, UnavailableError>
  readonly bindingsForSession: (sessionID: string) => Effect.Effect<Messenger.BindingInfo[], UnavailableError>
  readonly bindingsForAccount: (accountID: Messenger.AccountID) => Effect.Effect<Messenger.BindingInfo[]>
  readonly listBindings: () => Effect.Effect<Messenger.BindingInfo[]>
  readonly removeBinding: (id: Messenger.BindingID) => Effect.Effect<void>
  readonly setBindingStatus: (id: Messenger.BindingID, status: Messenger.BindingStatus) => Effect.Effect<void>

  readonly getCursor: (accountID: Messenger.AccountID) => Effect.Effect<unknown>
  readonly setCursor: (accountID: Messenger.AccountID, value: unknown) => Effect.Effect<void>

  readonly chargeInitiation: (input: {
    readonly at: number
    readonly cap: number
  }) => Effect.Effect<InitiationCharge, UnavailableError>

  readonly recordMessage: (line: HistoryLine) => Effect.Effect<void, UnavailableError>
  readonly hasHistory: (correspondent: Correspondent) => Effect.Effect<boolean, UnavailableError>
  readonly history: (input: {
    readonly accountID: Messenger.AccountID
    readonly chatID: string
    readonly senderID?: string
    readonly limit: number
  }) => Effect.Effect<readonly HistoryLine[], UnavailableError>
}

export type InitiationCharge =
  | { readonly kind: "charged"; readonly used: number; readonly day: string }
  /** Today's budget is gone. Nothing was charged — a refusal must never cost a slot it did not use. */
  | { readonly kind: "exhausted" }

export const INITIATION_SCOPE = "global"

export const MESSENGER_INBOUND_PRUNE_BATCH = 500

export const pruneRoutedInbound = (db: Db, now: number, retentionMs = LogSettings.maxAgeMs()): Effect.Effect<void> =>
  db
    .run(
      sql`
      DELETE FROM "messenger_inbound"
      WHERE rowid IN (
        SELECT old.rowid
        FROM "messenger_inbound" AS old
        WHERE old."time_routed" IS NOT NULL
          AND old."time_routed" < ${now - retentionMs}
          AND EXISTS (
            SELECT 1
            FROM "messenger_inbound" AS newer
            WHERE newer."account_id" = old."account_id"
              AND newer."chat_id" = old."chat_id"
              AND newer."time_routed" IS NOT NULL
              AND newer."time_routed" > old."time_routed"
          )
        ORDER BY old."time_routed" ASC
        LIMIT ${MESSENGER_INBOUND_PRUNE_BATCH}
      )
    `,
    )
    .pipe(Effect.orDie)

export const initiationDay = (at: number): string => new Date(at).toISOString().slice(0, 10)

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/MessengerStore") {}

type AccountRow = typeof MessengerAccountTable.$inferSelect
type ChatRow = typeof MessengerChatTable.$inferSelect
type BindingRow = typeof MessengerBindingTable.$inferSelect
type ContactRow = typeof MessengerContactTable.$inferSelect

const accountFromRow = (row: AccountRow): Messenger.AccountInfo =>
  new Messenger.AccountInfo({
    id: row.id,
    agentID: row.agent_id,
    driverID: row.driver_id,
    label: row.label,
    enabled: row.enabled,
    ...(row.credential_id === null ? {} : { credentialID: row.credential_id as Messenger.AccountInfo["credentialID"] }),
    settings: (row.settings ?? {}) as Record<string, string>,
  })

const chatFromRow = (row: ChatRow): Messenger.ChatInfo =>
  new Messenger.ChatInfo({
    accountID: row.account_id,
    chatID: row.chat_id,
    kind: row.kind,
    title: row.title,
    lastSeen: row.last_seen,
    access: {
      proposed: row.proposed_access ?? "unknown",
      ...(row.declared_access === null ? {} : { declared: row.declared_access }),
    },
  })

const bindingFromRow = (row: BindingRow): Messenger.BindingInfo =>
  new Messenger.BindingInfo({
    id: row.id,
    accountID: row.account_id,
    chatID: row.chat_id,
    sessionID: row.session_id as Messenger.BindingInfo["sessionID"],
    trust: row.trust,
    status: row.status,
  })

const nameTheFault = <A, E>(query: Effect.Effect<A, E>, what: string): Effect.Effect<A, UnavailableError> =>
  query.pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause)
        ? Effect.failCause(cause as Cause.Cause<never>)
        : Log.event("messenger.store.read.failed", {
            "messenger.operation": what,
            "messenger.cause": Log.fault(cause),
          }).pipe(Effect.flatMap(() => Effect.fail(new UnavailableError({ read: what, detail: Cause.pretty(cause) })))),
    ),
  )

export type Attempt<A> =
  | { readonly read: true; readonly value: A }
  | { readonly read: false; readonly value: undefined }

export const attempted = <A>(query: Effect.Effect<A, UnavailableError>): Effect.Effect<Attempt<A>> =>
  query.pipe(
    Effect.map((value): Attempt<A> => ({ read: true, value })),
    Effect.orElseSucceed((): Attempt<A> => ({ read: false, value: undefined })),
  )

const contactFromRow = (row: ContactRow): ContactInfo => ({
  accountID: row.account_id,
  senderID: row.sender_id,
  name: row.name,
  trust: row.trust,
  pairedAt: row.paired_at ?? undefined,
})

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service

    return Service.of({
      listAccounts: Effect.fn("MessengerStore.listAccounts")(function* () {
        const rows = yield* nameTheFault(db.select().from(MessengerAccountTable).all(), "listAccounts()")
        return rows.map(accountFromRow)
      }),
      getAccount: Effect.fn("MessengerStore.getAccount")(function* (id) {
        const row = yield* db
          .select()
          .from(MessengerAccountTable)
          .where(eq(MessengerAccountTable.id, id))
          .get()
          .pipe(Effect.orDie)
        return row === undefined ? undefined : accountFromRow(row)
      }),
      createAccount: Effect.fn("MessengerStore.createAccount")(function* (input) {
        const id = Messenger.AccountID.create()
        yield* db
          .insert(MessengerAccountTable)
          .values({
            id,
            agent_id: input.agentID,
            driver_id: input.driverID,
            label: input.label,
            enabled: input.enabled,
            credential_id: input.credentialID ?? null,
            settings: input.settings,
          })
          .run()
          .pipe(Effect.orDie)
        return new Messenger.AccountInfo({
          id,
          agentID: input.agentID,
          driverID: input.driverID,
          label: input.label,
          enabled: input.enabled,
          ...(input.credentialID === undefined
            ? {}
            : { credentialID: input.credentialID as Messenger.AccountInfo["credentialID"] }),
          settings: input.settings,
        })
      }),
      updateAccount: Effect.fn("MessengerStore.updateAccount")(function* (id, patch) {
        yield* db
          .update(MessengerAccountTable)
          .set({
            ...(patch.label === undefined ? {} : { label: patch.label }),
            ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
            ...(patch.credentialID === undefined ? {} : { credential_id: patch.credentialID }),
            ...(patch.settings === undefined ? {} : { settings: patch.settings }),
          })
          .where(eq(MessengerAccountTable.id, id))
          .run()
          .pipe(Effect.orDie)
      }),
      removeAccount: Effect.fn("MessengerStore.removeAccount")(function* (id) {
        yield* db.delete(MessengerMessageTable).where(eq(MessengerMessageTable.account_id, id)).run().pipe(Effect.orDie)
        yield* db.delete(MessengerBindingTable).where(eq(MessengerBindingTable.account_id, id)).run().pipe(Effect.orDie)
        yield* db.delete(MessengerContactTable).where(eq(MessengerContactTable.account_id, id)).run().pipe(Effect.orDie)
        yield* db.delete(MessengerInboundTable).where(eq(MessengerInboundTable.account_id, id)).run().pipe(Effect.orDie)
        yield* db.delete(MessengerChatTable).where(eq(MessengerChatTable.account_id, id)).run().pipe(Effect.orDie)
        yield* db.delete(MessengerCursorTable).where(eq(MessengerCursorTable.account_id, id)).run().pipe(Effect.orDie)
        yield* db.delete(MessengerAccountTable).where(eq(MessengerAccountTable.id, id)).run().pipe(Effect.orDie)
      }),

      claimInbound: Effect.fn("MessengerStore.claimInbound")(function* (input) {
        const existing = yield* db
          .select({ routed: MessengerInboundTable.time_routed })
          .from(MessengerInboundTable)
          .where(
            and(
              eq(MessengerInboundTable.account_id, input.accountID),
              eq(MessengerInboundTable.chat_id, input.chatID),
              eq(MessengerInboundTable.message_id, input.messageID),
            ),
          )
          .get()
          .pipe(Effect.orDie)
        if (existing) return existing.routed === null ? ("recovering" as const) : ("delivered" as const)
        yield* db
          .insert(MessengerInboundTable)
          .values({ account_id: input.accountID, chat_id: input.chatID, message_id: input.messageID })
          .onConflictDoNothing()
          .run()
          .pipe(Effect.orDie)
        return "fresh" as const
      }),
      markInboundRouted: Effect.fn("MessengerStore.markInboundRouted")(function* (input) {
        yield* db
          .update(MessengerInboundTable)
          .set({ time_routed: input.at })
          .where(
            and(
              eq(MessengerInboundTable.account_id, input.accountID),
              eq(MessengerInboundTable.chat_id, input.chatID),
              eq(MessengerInboundTable.message_id, input.messageID),
            ),
          )
          .run()
          .pipe(Effect.orDie)
        yield* pruneRoutedInbound(db, input.at)
      }),
      seenChat: Effect.fn("MessengerStore.seenChat")(function* (input) {
        yield* db
          .insert(MessengerChatTable)
          .values({
            account_id: input.accountID,
            chat_id: input.chatID,
            kind: input.kind,
            title: input.title,
            last_seen: input.at,
            proposed_access: input.proposedAccess ?? "unknown",
          })
          .onConflictDoUpdate({
            target: [MessengerChatTable.account_id, MessengerChatTable.chat_id],
            set: {
              kind: input.kind,
              title: input.title,
              last_seen: input.at,
              proposed_access: input.proposedAccess ?? "unknown",
            },
          })
          .run()
          .pipe(Effect.orDie)
      }),
      getChat: Effect.fn("MessengerStore.getChat")(function* (accountID, chatID) {
        const row = yield* nameTheFault(
          db
            .select()
            .from(MessengerChatTable)
            .where(and(eq(MessengerChatTable.account_id, accountID), eq(MessengerChatTable.chat_id, chatID)))
            .get(),
          `getChat(${accountID}, ${chatID})`,
        )
        return row === undefined ? undefined : chatFromRow(row)
      }),
      declareChatAccess: Effect.fn("MessengerStore.declareChatAccess")(function* (input) {
        const row = yield* db
          .select()
          .from(MessengerChatTable)
          .where(and(eq(MessengerChatTable.account_id, input.accountID), eq(MessengerChatTable.chat_id, input.chatID)))
          .get()
          .pipe(Effect.orDie)
        if (row === undefined) return false
        yield* db
          .update(MessengerChatTable)
          .set({ declared_access: input.access ?? null })
          .where(and(eq(MessengerChatTable.account_id, input.accountID), eq(MessengerChatTable.chat_id, input.chatID)))
          .run()
          .pipe(Effect.orDie)
        return true
      }),
      listChats: Effect.fn("MessengerStore.listChats")(function* (accountID) {
        const rows = yield* db
          .select()
          .from(MessengerChatTable)
          .where(eq(MessengerChatTable.account_id, accountID))
          .all()
          .pipe(Effect.orDie)
        return rows.map(chatFromRow).sort((a, b) => b.lastSeen - a.lastSeen)
      }),
      hasInbound: Effect.fn("MessengerStore.hasInbound")(function* (accountID, chatID) {
        const row = yield* nameTheFault(
          db
            .select({ messageID: MessengerInboundTable.message_id })
            .from(MessengerInboundTable)
            .where(and(eq(MessengerInboundTable.account_id, accountID), eq(MessengerInboundTable.chat_id, chatID)))
            .get(),
          `hasInbound(${accountID}, ${chatID})`,
        )
        return row !== undefined
      }),

      upsertContact: Effect.fn("MessengerStore.upsertContact")(function* (contact) {
        yield* db
          .insert(MessengerContactTable)
          .values({
            account_id: contact.accountID,
            sender_id: contact.senderID,
            name: contact.name,
            trust: contact.trust,
            paired_at: contact.pairedAt ?? null,
          })
          .onConflictDoUpdate({
            target: [MessengerContactTable.account_id, MessengerContactTable.sender_id],
            set: { name: contact.name, trust: contact.trust, paired_at: contact.pairedAt ?? null },
          })
          .run()
          .pipe(Effect.orDie)
      }),
      getContact: Effect.fn("MessengerStore.getContact")(function* (accountID, senderID) {
        const row = yield* db
          .select()
          .from(MessengerContactTable)
          .where(and(eq(MessengerContactTable.account_id, accountID), eq(MessengerContactTable.sender_id, senderID)))
          .get()
          .pipe(Effect.orDie)
        return row === undefined ? undefined : contactFromRow(row)
      }),
      listContacts: Effect.fn("MessengerStore.listContacts")(function* (accountID) {
        const rows = yield* db
          .select()
          .from(MessengerContactTable)
          .where(eq(MessengerContactTable.account_id, accountID))
          .all()
          .pipe(Effect.orDie)
        return rows.map(contactFromRow)
      }),
      removeContact: Effect.fn("MessengerStore.removeContact")(function* (accountID, senderID) {
        yield* db
          .delete(MessengerContactTable)
          .where(and(eq(MessengerContactTable.account_id, accountID), eq(MessengerContactTable.sender_id, senderID)))
          .run()
          .pipe(Effect.orDie)
      }),

      createBinding: Effect.fn("MessengerStore.createBinding")(function* (input) {
        const existing = yield* db
          .select()
          .from(MessengerBindingTable)
          .where(
            and(eq(MessengerBindingTable.account_id, input.accountID), eq(MessengerBindingTable.chat_id, input.chatID)),
          )
          .get()
          .pipe(Effect.orDie)
        if (existing !== undefined)
          return yield* Effect.fail(new ChatAlreadyBoundError({ sessionID: existing.session_id }))
        const id = Messenger.BindingID.create()
        yield* db
          .insert(MessengerBindingTable)
          .values({
            id,
            account_id: input.accountID,
            chat_id: input.chatID,
            session_id: input.sessionID,
            trust: input.trust,
            status: "active",
          })
          .run()
          .pipe(Effect.orDie)
        return bindingFromRow({
          id,
          account_id: input.accountID,
          chat_id: input.chatID,
          session_id: input.sessionID,
          trust: input.trust,
          status: "active",
          time_created: 0,
          time_updated: 0,
        })
      }),
      bindingForChat: Effect.fn("MessengerStore.bindingForChat")(function* (accountID, chatID) {
        const row = yield* nameTheFault(
          db
            .select()
            .from(MessengerBindingTable)
            .where(and(eq(MessengerBindingTable.account_id, accountID), eq(MessengerBindingTable.chat_id, chatID)))
            .get(),
          `bindingForChat(${accountID}, ${chatID})`,
        )
        return row === undefined ? undefined : bindingFromRow(row)
      }),
      bindingsForSession: Effect.fn("MessengerStore.bindingsForSession")(function* (sessionID) {
        const rows = yield* nameTheFault(
          db.select().from(MessengerBindingTable).where(eq(MessengerBindingTable.session_id, sessionID)).all(),
          `bindingsForSession(${sessionID})`,
        )
        return rows.map(bindingFromRow)
      }),
      bindingsForAccount: Effect.fn("MessengerStore.bindingsForAccount")(function* (accountID) {
        const rows = yield* db
          .select()
          .from(MessengerBindingTable)
          .where(eq(MessengerBindingTable.account_id, accountID))
          .all()
          .pipe(Effect.orDie)
        return rows.map(bindingFromRow)
      }),
      listBindings: Effect.fn("MessengerStore.listBindings")(function* () {
        const rows = yield* db.select().from(MessengerBindingTable).all().pipe(Effect.orDie)
        return rows.map(bindingFromRow)
      }),
      removeBinding: Effect.fn("MessengerStore.removeBinding")(function* (id) {
        yield* db.delete(MessengerBindingTable).where(eq(MessengerBindingTable.id, id)).run().pipe(Effect.orDie)
      }),
      setBindingStatus: Effect.fn("MessengerStore.setBindingStatus")(function* (id, status) {
        yield* db
          .update(MessengerBindingTable)
          .set({ status })
          .where(eq(MessengerBindingTable.id, id))
          .run()
          .pipe(Effect.orDie)
      }),

      getCursor: Effect.fn("MessengerStore.getCursor")(function* (accountID) {
        const row = yield* db
          .select()
          .from(MessengerCursorTable)
          .where(eq(MessengerCursorTable.account_id, accountID))
          .get()
          .pipe(Effect.orDie)
        return row?.cursor
      }),
      setCursor: Effect.fn("MessengerStore.setCursor")(function* (accountID, value) {
        yield* db
          .insert(MessengerCursorTable)
          .values({ account_id: accountID, cursor: value })
          .onConflictDoUpdate({ target: MessengerCursorTable.account_id, set: { cursor: value } })
          .run()
          .pipe(Effect.orDie)
      }),

      chargeInitiation: Effect.fn("MessengerStore.chargeInitiation")(function* (input) {
        if (input.cap < 1) return { kind: "exhausted" } satisfies InitiationCharge
        const today = initiationDay(input.at)
        const day = sql.identifier(MessengerInitiationTable.day.name)
        const count = sql.identifier(MessengerInitiationTable.count.name)
        const rows = yield* nameTheFault(
          db
            .insert(MessengerInitiationTable)
            .values({
              scope: INITIATION_SCOPE,
              day: today,
              count: 1,
              time_created: input.at,
              time_updated: input.at,
            })
            .onConflictDoUpdate({
              target: MessengerInitiationTable.scope,
              set: {
                day: sql`CASE WHEN ${today} > ${day} THEN ${today} ELSE ${day} END`,
                count: sql`CASE WHEN ${today} > ${day} THEN 1 ELSE ${count} + 1 END`,
                time_updated: input.at,
              },
              setWhere: sql`${today} > ${day} OR ${count} < ${input.cap}`,
            })
            .returning({ day: MessengerInitiationTable.day, count: MessengerInitiationTable.count })
            .all(),
          `chargeInitiation(${today})`,
        )
        const charged = rows[0]
        return charged === undefined
          ? ({ kind: "exhausted" } satisfies InitiationCharge)
          : ({ kind: "charged", used: charged.count, day: charged.day } satisfies InitiationCharge)
      }),

      recordMessage: Effect.fn("MessengerStore.recordMessage")(function* (line) {
        yield* nameTheFault(
          db
            .insert(MessengerMessageTable)
            .values({
              account_id: line.accountID,
              chat_id: line.chatID,
              message_id: line.messageID ?? null,
              sender_id: line.senderID ?? null,
              author: line.author ?? null,
              direction: line.direction,
              text: line.text,
              at: line.at,
            })
            .onConflictDoNothing()
            .run(),
          `recordMessage(${line.chatID})`,
        )
        const kept = db
          .select({ id: MessengerMessageTable.id })
          .from(MessengerMessageTable)
          .where(and(eq(MessengerMessageTable.account_id, line.accountID), eq(MessengerMessageTable.chat_id, line.chatID)))
          .orderBy(desc(MessengerMessageTable.id))
          .limit(1)
          .offset(HISTORY_KEPT - 1)
        const oldestKept = yield* nameTheFault(kept.get(), `recordMessage.oldest(${line.chatID})`)
        if (oldestKept === undefined) return
        yield* nameTheFault(
          db
            .delete(MessengerMessageTable)
            .where(
              and(
                eq(MessengerMessageTable.account_id, line.accountID),
                eq(MessengerMessageTable.chat_id, line.chatID),
                lt(MessengerMessageTable.id, oldestKept.id),
              ),
            )
            .run(),
          `recordMessage.trim(${line.chatID})`,
        )
      }),

      hasHistory: Effect.fn("MessengerStore.hasHistory")(function* (correspondent) {
        const bySender = eq(MessengerMessageTable.sender_id, correspondent.senderID)
        const row = yield* nameTheFault(
          db
            .select({ id: MessengerMessageTable.id })
            .from(MessengerMessageTable)
            .where(
              and(
                eq(MessengerMessageTable.account_id, correspondent.accountID),
                correspondent.direct ? or(bySender, eq(MessengerMessageTable.chat_id, correspondent.chatID)) : bySender,
                correspondent.messageID === undefined
                  ? undefined
                  : sql`NOT (${MessengerMessageTable.chat_id} = ${correspondent.chatID} AND ${MessengerMessageTable.message_id} IS ${correspondent.messageID})`,
              ),
            )
            .limit(1)
            .get(),
          `hasHistory(${correspondent.senderID})`,
        )
        return row !== undefined
      }),

      history: Effect.fn("MessengerStore.history")(function* (input) {
        const rows = yield* nameTheFault(
          db
            .select()
            .from(MessengerMessageTable)
            .where(
              and(
                eq(MessengerMessageTable.account_id, input.accountID),
                input.senderID === undefined
                  ? eq(MessengerMessageTable.chat_id, input.chatID)
                  : or(eq(MessengerMessageTable.chat_id, input.chatID), eq(MessengerMessageTable.sender_id, input.senderID)),
              ),
            )
            .orderBy(desc(MessengerMessageTable.at), desc(MessengerMessageTable.id))
            .limit(input.limit)
            .all(),
          `history(${input.chatID})`,
        )
        return rows.reverse().map(
          (row): HistoryLine => ({
            accountID: row.account_id,
            chatID: row.chat_id,
            ...(row.message_id === null ? {} : { messageID: row.message_id }),
            ...(row.sender_id === null ? {} : { senderID: row.sender_id }),
            ...(row.author === null ? {} : { author: row.author }),
            direction: row.direction,
            text: row.text,
            at: row.at,
          }),
        )
      }),
    })
  }),
)

export const node = makeGlobalNode({ service: Service, layer, deps: [Database.node] })
