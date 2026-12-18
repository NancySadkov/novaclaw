export * as MessengerTool from "./messenger"

import { FailureCause } from "./failure-cause"
import { Directory } from "../util/directory"
import fs from "node:fs/promises"
import path from "node:path"
import { ToolFailure } from "@novaclaw/llm"
import { AgentV2 } from "../agent"
import { Effect, Layer, Schema } from "effect"
import { Messenger } from "@novaclaw/schema/messenger"
import type { ModerationAct } from "../messenger/driver"
import { makeLocationNode } from "../effect/app-node"
import { FSUtil } from "../fs-util"
import { HostExec } from "../host-exec"
import { Location } from "../location"
import { LocationMutation } from "../location-mutation"
import { MessengerDrivers } from "../messenger/drivers"
import { MessengerGatewayHandle } from "../messenger/gateway-handle"
import { MessengerPipeline } from "../messenger/pipeline"
import { MessengerStore } from "../messenger/store"
import { Access } from "../access"
import { SessionOrigin } from "../session/origin"
import { SessionStore } from "../session/store"
import { displayPath } from "../util/path"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"


export const name = "messenger"

const StatusOp = Schema.Struct({
  op: Schema.Literal("status"),
})

const ChatsOp = Schema.Struct({
  op: Schema.Literal("chats"),
  account: Schema.String.pipe(Schema.optional).annotate({
    description: "Account id (msa_…) or label; omit if only one",
  }),
})

const HistoryOp = Schema.Struct({
  op: Schema.Literal("history"),
  chat: Schema.String.annotate({ description: "Chat id from `chats`" }),
  account: Schema.String.pipe(Schema.optional).annotate({
    description: "Account id (msa_…) or label; omit if only one",
  }),
  limit: Schema.Finite.pipe(Schema.optional).annotate({ description: "Max messages, default 50, cap 200" }),
  purpose: Schema.Literals(["correspondence", "research"])
    .pipe(Schema.optional)
    .annotate({
      description:
        "correspondence (default): stays in this conversation. research: required to cite outside; only " +
        "chats #<OPERATOR_NAME> marked public source, else refused",
    }),
})

const SendOp = Schema.Struct({
  op: Schema.Literal("send"),
  chat: Schema.String.annotate({ description: "Chat id from `chats`" }),
  text: Schema.String.annotate({ description: "Text, sent as #<OPERATOR_NAME> at human pace" }),
  reply: Schema.String.pipe(Schema.optional).annotate({
    description:
      "Message id to reply to, from `msg …` header or history; use in busy groups",
  }),
  initiate: Schema.Boolean.pipe(Schema.optional).annotate({
    description:
      "true only for cold first contact; asks #<OPERATOR_NAME> each time, few per day. Off for replies " +
      "and chats that messaged you; not from client or audience chat. Prefer asking person to message first",
  }),
  account: Schema.String.pipe(Schema.optional).annotate({
    description: "Account id (msa_…) or label; omit if only one",
  }),
})

const ConnectOp = Schema.Struct({
  op: Schema.Literal("connect"),
  chat: Schema.String.annotate({
    description: "Chat id to bind this session to; inbound messages become your turns",
  }),
  trust: Schema.Literals(["operator", "client", "audience"]).annotate({
    description:
      "operator: owner/family, full control; client: customer, careful; audience: public, moderate only. Ask #<OPERATOR_NAME> if unsure",
  }),
  account: Schema.String.pipe(Schema.optional).annotate({
    description: "Account id (msa_…) or label; omit if only one",
  }),
  force: Schema.Boolean.pipe(Schema.optional).annotate({
    description:
      "true only after #<OPERATOR_NAME> confirms: bind client/audience chat to auto-approve (bypass) session",
  }),
})

const DisconnectOp = Schema.Struct({
  op: Schema.Literal("disconnect"),
  chat: Schema.String.pipe(Schema.optional).annotate({
    description: "Chat id to unbind, default this session's binding",
  }),
  account: Schema.String.pipe(Schema.optional).annotate({
    description: "Account id or label; omit if only one",
  }),
})

const UploadOp = Schema.Struct({
  op: Schema.Literal("upload"),
  chat: Schema.String.annotate({ description: "Chat id from `chats`" }),
  path: Schema.String.annotate({ description: "Workspace file, relative to session folder" }),
  caption: Schema.String.pipe(Schema.optional).annotate({ description: "Text sent with file" }),
  account: Schema.String.pipe(Schema.optional).annotate({
    description: "Account id (msa_…) or label; omit if only one",
  }),
})

const DownloadOp = Schema.Struct({
  op: Schema.Literal("download"),
  chat: Schema.String.annotate({ description: "Chat id" }),
  message: Schema.String.annotate({
    description: "Message id with attachments",
  }),
  path: Schema.String.pipe(Schema.optional).annotate({
    description:
      "Save path relative to session folder: file for one attachment, folder for several; default downloads/",
  }),
  account: Schema.String.pipe(Schema.optional).annotate({
    description: "Account id (msa_…) or label; omit if only one",
  }),
})

const ModerateOp = Schema.Struct({
  op: Schema.Literal("moderate"),
  chat: Schema.String.annotate({ description: "Chat id from `chats`" }),
  act: Schema.Literals(["delete", "ban", "kick", "mute", "pin", "approve", "lock"]).annotate({
    description:
      "delete message · ban/kick/mute member (server chat only) · pin message · approve removed or reported item · lock chat against replies. Unsupported act is refused",
  }),
  message: Schema.String.pipe(Schema.optional).annotate({
    description: "Message id; required for delete, pin, approve",
  }),
  user: Schema.String.pipe(Schema.optional).annotate({ description: "User id; required for ban, kick, mute" }),
  seconds: Schema.Finite.pipe(Schema.optional).annotate({
    description:
      "mute: duration, default 600, platform-capped. ban: also delete member's messages from last N seconds where supported",
  }),
  days: Schema.Finite.pipe(Schema.optional).annotate({
    description:
      "ban only: temporary, N days; platforms without temporary bans refuse",
  }),
  account: Schema.String.pipe(Schema.optional).annotate({
    description: "Account id (msa_…) or label; omit if only one",
  }),
})

export const Input = Schema.Union([
  StatusOp,
  ChatsOp,
  HistoryOp,
  SendOp,
  ConnectOp,
  DisconnectOp,
  UploadOp,
  DownloadOp,
  ModerateOp,
])

export const buildModerationAct = (input: {
  readonly act: "delete" | "ban" | "kick" | "mute" | "pin" | "approve" | "lock"
  readonly message?: string
  readonly user?: string
  readonly seconds?: number
  readonly days?: number
}): ModerationAct | { readonly error: string } => {
  const message = input.message?.trim()
  const user = input.user?.trim()
  switch (input.act) {
    case "delete":
      return message
        ? { act: "delete", messageID: message }
        : { error: "delete needs a message id (from history/chat headers)." }
    case "pin":
      return message ? { act: "pin", messageID: message } : { error: "pin needs a message id." }
    case "approve":
      return message
        ? { act: "approve", messageID: message }
        : { error: "approve needs the message id of the item to restore." }
    case "lock":
      return { act: "lock" }
    case "ban":
      return user
        ? {
            act: "ban",
            userID: user,
            ...(input.seconds === undefined ? {} : { purgeSeconds: Math.max(0, Math.floor(input.seconds)) }),
            ...(input.days === undefined ? {} : { durationDays: Math.max(1, Math.floor(input.days)) }),
          }
        : { error: "ban needs a user id." }
    case "kick":
      return user ? { act: "kick", userID: user } : { error: "kick needs a user id." }
    case "mute":
      return user
        ? {
            act: "mute",
            userID: user,
            ...(input.seconds === undefined ? {} : { seconds: Math.max(1, Math.floor(input.seconds)) }),
          }
        : { error: "mute needs a user id." }
  }
}

const Output = Schema.Struct({
  outcome: Schema.Literals(["ok", "failed", "unavailable"]),
  message: Schema.String,
})
type Output = typeof Output.Type

export const modelText = (output: Output): string =>
  output.outcome === "unavailable"
    ? `${output.message}\nNothing was sent and nothing was changed. Calling this tool again will not help until that is fixed — tell the operator what is broken, and use another way to reach anyone waiting if it is urgent.`
    : output.message

export const initiationRefusal = (hostility: HostExec.Hostility): Output | undefined => {
  if (hostility === false) return undefined
  if (hostility === "unknown")
    return {
      outcome: "unavailable",
      message:
        "I couldn't start a new conversation: this instance's messenger database can't be read, so I " +
        "can't tell whether this session is being driven by somebody else's chat. Writing to a person " +
        "who has never messaged us is only allowed when that question has an answer, so nothing was " +
        "sent and nothing was lost. The operator can check Officer Settings → Messengers.",
    } satisfies Output
  return {
    outcome: "failed",
    message:
      "I can't start a new conversation from this session: it is driven by a messenger chat belonging " +
      "to a client or an audience rather than to the operator. Writing to someone uninvited on the operator's " +
      "account is theirs to ask for, in NovaClaw itself — not something a correspondent can request " +
      "through a chat. Nothing was sent. Answer inside this conversation instead, or ask the person to " +
      "message this account first.",
  } satisfies Output
}

const STORE_UNAVAILABLE =
  "This instance's messenger database could not be read, so I can't tell which accounts, chats or " +
  "bindings exist. That is a fault in this NovaClaw instance, not in your request — the operator can " +
  "check Officer Settings → Messengers."


const oneLine = (text: string) => text.replaceAll(/\s+/g, " ").trim()

const statusLine = (status: Messenger.AccountStatus): string => {
  switch (status.state) {
    case "connected":
      return "connected"
    case "connecting":
      return "connecting"
    case "backoff":
      return `reconnecting (${status.message})`
    case "challenge":
      return `needs the operator (${status.message})`
    case "error":
      return `error (${status.message})`
    case "disabled":
      return "off"
    case "airgapped":
      return "off (airgapped)"
  }
}

const accessTag = (access: Messenger.SourceLabel): string => {
  const decision = Messenger.Source.resolve(access)
  if (decision.access === "public") return "public source"
  if (decision.access === "private") return "private — never cite"
  return access.proposed === "public" ? "unconfirmed — not citable" : "unlabelled — not citable"
}


export const formatChats = (chats: ReadonlyArray<Messenger.ChatInfo>): string => {
  if (chats.length === 0) return ""
  return (
    SessionOrigin.externalContentFrame("chat names from the messaging platform") +
    chats.map((chat) => `${chat.chatID} · [${chat.kind} · ${accessTag(chat.access)}] ${oneLine(chat.title)}`).join("\n")
  )
}

export const formatHistory = (
  messages: ReadonlyArray<{ senderName: string; outgoing: boolean; text?: string; at: number }>,
): string => {
  if (messages.length === 0) return ""
  return (
    SessionOrigin.externalContentFrame("a messenger conversation") +
    messages
      .map((message) => {
        const when = new Date(message.at).toISOString().slice(0, 16).replace("T", " ")
        const who = message.outgoing ? "me" : oneLine(message.senderName)
        return `${when} ${who}: ${message.text === undefined ? "(no text)" : oneLine(message.text)}`
      })
      .join("\n")
  )
}

export const metadata = {
  sideEffect: "non-idempotent",
  description:
    "Read and send #<OPERATOR_NAME>'s messages and emails via connected accounts: Telegram, Discord, IRC, " +
    "Gmail, Outlook, IMAP. This is your mail and chat access: when #<OPERATOR_NAME> mentions mail, inbox " +
    'or messages, start with {"op":"status"}. ' +
    "Ops: status: accounts, connection state, session bindings · chats: conversations or email threads, " +
    "ids for other ops · history: one chat's recent messages, oldest first · send: as #<OPERATOR_NAME>, " +
    "human pace; chat that never messaged account is cold start, refused without initiate:true · " +
    "connect: bind session to chat with trust tier · disconnect · upload: workspace file · download: all " +
    "attachments of one message · moderate: delete/ban/kick/mute/pin where platform supports. " +
    "Messages private: never forward unasked. " +
    "Research source for chat-only publishers (Telegram channels, Discord news, subreddits) webfetch " +
    "cannot read: chats, then history; prefer over fetching platform site; cite channel and post date. " +
    'For research pass purpose:"research" and read only chats labelled "public source"; chat kind proves ' +
    'nothing. "private — never cite", "unlabelled", "unconfirmed": readable as correspondence when asked, ' +
    "never quoted, summarized or cited outside this conversation. Only #<OPERATOR_NAME> can mark public, " +
    "in Officer Settings → Messengers",
  input: Input,
  output: Output,
} as const

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const store = yield* MessengerStore.Service
    const drivers = yield* MessengerDrivers.Service
    const location = yield* Location.Service
    const mutation = yield* LocationMutation.Service
    const sessions = yield* SessionStore.Service
    const access = yield* Access.Service

    const OFFLINE_GATEWAY =
      "The messenger service isn't running on this instance (offline/airgapped, or still starting). Check Officer Settings → Messengers."

    const chainHasHostileBinding = (sessionID: string): Effect.Effect<HostExec.Hostility> =>
      HostExec.chainHasHostileBinding(sessionID, {
        bindingsForSession: (id) => store.bindingsForSession(id),
        parentOf: (id) => sessions.get(id as never).pipe(Effect.map((session) => session?.parentID)),
      })

    type Resolved =
      | { readonly miss: Output; readonly account?: undefined }
      | { readonly miss?: undefined; readonly account: Messenger.AccountInfo }

    const resolveAccount = (
      selector: string | undefined,
      agentID: AgentV2.ID,
      allowed?: ReadonlySet<Messenger.AccountID>,
    ): Effect.Effect<Resolved> =>
      Effect.gen(function* () {
        const listed = yield* MessengerStore.attempted(store.listAccounts())
        if (!listed.read) return { miss: { outcome: "unavailable", message: STORE_UNAVAILABLE } satisfies Output }
        const owned = listed.value.filter((account) => account.agentID === agentID)
        const accounts = allowed === undefined ? owned : owned.filter((account) => allowed.has(account.id))
        if (accounts.length === 0)
          return {
            miss: {
              outcome: "failed",
              message: "No messenger accounts are set up. Ask the operator to add one in Officer Settings → Messengers.",
            } satisfies Output,
          }
        if (selector === undefined) {
          if (accounts.length === 1) return { account: accounts[0]! }
          return {
            miss: {
              outcome: "failed",
              message:
                `Several accounts exist — name one: ` +
                accounts.map((account) => `${account.id} (${account.label})`).join(", "),
            } satisfies Output,
          }
        }
        const wanted = selector.trim().toLowerCase()
        const match = accounts.find(
          (account) =>
            account.id.toLowerCase() === wanted ||
            account.label.toLowerCase() === wanted ||
            account.driverID.toLowerCase() === wanted,
        )
        if (match === undefined)
          return {
            miss: {
              outcome: "failed",
              message:
                `No account matches "${selector}". Known: ` +
                accounts.map((account) => `${account.id} (${account.label})`).join(", "),
            } satisfies Output,
          }
        return { account: match }
      })

    type ReadScope = false | "unknown" | ReadonlySet<string>
    const readScope = (sessionID: string): Effect.Effect<ReadScope> =>
      chainHasHostileBinding(sessionID).pipe(
        Effect.flatMap((hostility): Effect.Effect<ReadScope> => {
          if (hostility !== true) return Effect.succeed(hostility)
          return Effect.gen(function* () {
            const resources = new Set<string>()
            const seen = new Set<string>()
            let id: string | undefined = sessionID
            while (id !== undefined && !seen.has(id)) {
              seen.add(id)
              const bindings = yield* store.bindingsForSession(id)
              for (const binding of bindings) {
                if (binding.status !== "active" || binding.trust === "operator") continue
                resources.add(`${binding.accountID}:${binding.chatID}`)
              }
              id = (yield* sessions.get(id as never))?.parentID
            }
            return resources
          }).pipe(Effect.orElseSucceed(() => "unknown" as const))
        }),
      )

    const scopedReadRefusal = (scope: ReadScope, resource?: string): Output | undefined => {
      if (scope === false) return undefined
      if (scope === "unknown") return { outcome: "unavailable", message: STORE_UNAVAILABLE }
      if (resource !== undefined && scope.has(resource)) return undefined
      return {
        outcome: "failed",
        message:
          "This session is being driven by a client or audience conversation, so it may read only that bound conversation. Other accounts and chats stay private.",
      }
    }
    const scopedAccounts = (scope: ReadScope): ReadonlySet<Messenger.AccountID> | undefined =>
      scope instanceof Set
        ? new Set([...scope].map((resource) => Messenger.AccountID.make(resource.slice(0, resource.indexOf(":")))))
        : undefined

    type Contained = { readonly ok: true; readonly path: string } | { readonly ok: false; readonly message: string }
    const containedPath = (raw: string, options: { readonly readsContent: boolean; readonly outside: string }) =>
      mutation.resolve({ path: raw, kind: "file", readsContent: options.readsContent }).pipe(
        Effect.map(
          (target): Contained =>
            target.externalDirectory !== undefined
              ? { ok: false, message: options.outside }
              : { ok: true, path: target.canonical },
        ),
        Effect.catch((error) =>
          Effect.succeed<Contained>({ ok: false, message: options.outside }),
        ),
      )

    yield* tools
      .register({
        [name]: Tool.withDeferred(
          Tool.make({
            ...metadata,
            toModelOutput: ({ output }) => [{ type: "text", text: modelText(output) }],
            execute: (input, context) =>
              Effect.gen(function* () {
                const gateway = MessengerGatewayHandle.get()
                switch (input.op) {
                  case "status": {
                    const scope = yield* readScope(context.sessionID)
                    if (scope === "unknown") return scopedReadRefusal(scope)!
                    const listed = yield* MessengerStore.attempted(store.listAccounts())
                    if (!listed.read) return { outcome: "unavailable", message: STORE_UNAVAILABLE } satisfies Output
                    const allowedAccounts = scopedAccounts(scope)
                    const owned = listed.value.filter((account) => account.agentID === context.agent)
                    const accounts =
                      allowedAccounts === undefined ? owned : owned.filter((account) => allowedAccounts.has(account.id))
                    if (accounts.length === 0)
                      return {
                        outcome: "failed",
                        message:
                          "No messenger accounts are set up. Ask the operator to add one in Officer Settings → Messengers.",
                      } satisfies Output
                    const status =
                      gateway === undefined
                        ? new Map<Messenger.AccountID, Messenger.AccountStatus>()
                        : yield* gateway.status()
                    const bindings = yield* MessengerStore.attempted(store.bindingsForSession(context.sessionID))
                    const bound =
                      scope instanceof Set
                        ? `This chat is privacy-scoped to ${[...scope].join(", ")}.`
                        : !bindings.read
                          ? "I could not read this instance's binding table, so I can't say whether this chat is linked to a remote chat."
                          : bindings.value.length === 0
                            ? "This chat has no remote binding."
                            : bindings.value
                                .map(
                                  (binding) =>
                                    `This chat is bound to chat ${binding.chatID} on ${binding.accountID} (${binding.trust}).`,
                                )
                                .join("\n")
                    const lines = accounts.map((account) => {
                      const driver = drivers.get(account.driverID)
                      const state = status.get(account.id)
                      return `${account.id} · ${account.label} (${driver?.meta.name ?? account.driverID}) · ${state === undefined ? "off" : statusLine(state)}`
                    })
                    return {
                      outcome: bindings.read ? "ok" : "unavailable",
                      message: `${lines.join("\n")}\n${bound}`,
                    } satisfies Output
                  }
                  case "chats": {
                    if (gateway === undefined) return { outcome: "failed", message: OFFLINE_GATEWAY } satisfies Output
                    const scope = yield* readScope(context.sessionID)
                    const refusal = scopedReadRefusal(scope)
                    if (refusal !== undefined) return refusal
                    const resolved = yield* resolveAccount(input.account, context.agent)
                    if (resolved.account === undefined) return resolved.miss
                    const outcome = yield* gateway.chats(resolved.account.id)
                    if (!outcome.ok) return { outcome: "failed", message: outcome.reason } satisfies Output
                    if (outcome.chats.length === 0)
                      return {
                        outcome: "failed",
                        message: "No chats are visible on that account yet.",
                      } satisfies Output
                    return {
                      outcome: "ok",
                      message: formatChats([...outcome.chats]),
                    } satisfies Output
                  }
                  case "history": {
                    if (gateway === undefined) return { outcome: "failed", message: OFFLINE_GATEWAY } satisfies Output
                    const scope = yield* readScope(context.sessionID)
                    if (scope === "unknown") return scopedReadRefusal(scope)!
                    const resolved = yield* resolveAccount(input.account, context.agent, scopedAccounts(scope))
                    if (resolved.account === undefined) return resolved.miss
                    const refusal = scopedReadRefusal(scope, `${resolved.account.id}:${input.chat.trim()}`)
                    if (refusal !== undefined) return refusal
                    const limit = Math.max(1, Math.min(200, Math.floor(input.limit ?? 50)))
                    const outcome = yield* gateway.history({
                      accountID: resolved.account.id,
                      chatID: input.chat.trim(),
                      limit,
                      ...(input.purpose === undefined ? {} : { purpose: input.purpose }),
                    })
                    if (!outcome.ok) return { outcome: "failed", message: outcome.reason } satisfies Output
                    if (outcome.messages.length === 0)
                      return { outcome: "failed", message: "That chat has no fetchable messages." } satisfies Output
                    return { outcome: "ok", message: formatHistory([...outcome.messages]) } satisfies Output
                  }
                  case "send": {
                    if (gateway === undefined) return { outcome: "failed", message: OFFLINE_GATEWAY } satisfies Output
                    const resolved = yield* resolveAccount(input.account, context.agent)
                    if (resolved.account === undefined) return resolved.miss
                    const chatID = input.chat.trim()
                    const resource = `${resolved.account.id}:${chatID}`
                    const initiating = input.initiate === true
                    if (initiating) {
                      const refusal = initiationRefusal(yield* chainHasHostileBinding(context.sessionID))
                      if (refusal !== undefined) return refusal
                      yield* access.check({
                        sessionID: context.sessionID,
                        agent: context.agent,
                        need: "privileged",
                        subjects: [`starting a new conversation in ${resource}`],
                      })
                    }
                    const outcome = yield* gateway.send({
                      accountID: resolved.account.id,
                      chatID,
                      text: input.text,
                      ...(initiating ? { initiate: true } : {}),
                      ...(input.reply === undefined || input.reply.trim().length === 0
                        ? {}
                        : { replyTo: input.reply.trim() }),
                    })
                    if (outcome.kind === "refused")
                      return { outcome: "failed", message: outcome.reason } satisfies Output
                    if (outcome.kind === "unavailable")
                      return { outcome: "unavailable", message: outcome.reason } satisfies Output
                    return { outcome: "ok", message: "Sent (paced at human typing speed)." } satisfies Output
                  }
                  case "connect": {
                    const resolved = yield* resolveAccount(input.account, context.agent)
                    if (resolved.account === undefined) return resolved.miss
                    const chatID = input.chat.trim()
                    if (input.trust !== "operator" && input.force !== true) {
                      const refusal = MessengerPipeline.fullAccessBindRefusal({
                        trust: input.trust,
                        fullAccess: yield* access
                          .fullAccess(context.sessionID, context.agent)
                          .pipe(Effect.orElseSucceed(() => true)),
                        force: false,
                      })
                      if (refusal !== undefined) return { outcome: "failed", message: refusal } satisfies Output
                    }
                    const binding = yield* store
                      .createBinding({
                        accountID: resolved.account.id,
                        chatID,
                        sessionID: context.sessionID,
                        trust: input.trust,
                      })
                      .pipe(Effect.catch((error) => Effect.succeed({ error })))
                    if ("error" in binding)
                      return {
                        outcome: "failed",
                        message: `That chat is already bound to session ${binding.error.sessionID}. Disconnect it there first.`,
                      } satisfies Output
                    return {
                      outcome: "ok",
                      message: `Bound this session to chat ${chatID} as "${input.trust}". Its incoming messages will now become your turns.`,
                    } satisfies Output
                  }
                  case "upload": {
                    if (gateway === undefined) return { outcome: "failed", message: OFFLINE_GATEWAY } satisfies Output
                    const resolved = yield* resolveAccount(input.account, context.agent)
                    if (resolved.account === undefined) return resolved.miss
                    const caps = drivers.get(resolved.account.driverID)?.capabilities(resolved.account)
                    if (caps !== undefined && !caps.files.up)
                      return {
                        outcome: "failed",
                        message:
                          "This messenger can't carry files — paste the content as text or share a link instead.",
                      } satisfies Output
                    const contained = yield* containedPath(input.path.trim(), {
                      readsContent: true,
                      outside: "That path is outside this session's workspace — only workspace files can be uploaded.",
                    })
                    if (!contained.ok) return { outcome: "failed", message: contained.message } satisfies Output
                    const filePath = contained.path
                    const stat = yield* Effect.tryPromise(() => fs.stat(filePath)).pipe(
                      Effect.orElseSucceed(() => undefined),
                    )
                    if (stat === undefined || !stat.isFile())
                      return {
                        outcome: "failed",
                        message: `No file at ${displayPath(input.path.trim())}.`,
                      } satisfies Output
                    const maxBytes = caps?.files.maxBytes
                    if (maxBytes !== undefined && stat.size > maxBytes)
                      return {
                        outcome: "failed",
                        message: `That file is ${Math.round(stat.size / 1_000_000)} MB — this messenger caps uploads at ${Math.round(maxBytes / 1_000_000)} MB.`,
                      } satisfies Output
                    const data = yield* Effect.tryPromise(() => fs.readFile(filePath)).pipe(
                      Effect.mapError(
                        (error) =>
                          new ToolFailure({
                            message: FailureCause.sentence(`Could not read ${displayPath(input.path.trim())}`, error),
                          }),
                      ),
                    )
                    const outcome = yield* gateway.sendFile({
                      accountID: resolved.account.id,
                      chatID: input.chat.trim(),
                      file: {
                        name: path.basename(filePath),
                        mime: FSUtil.mimeType(filePath),
                        data: new Uint8Array(data),
                      },
                      ...(input.caption === undefined ? {} : { caption: input.caption }),
                    })
                    if (outcome.kind === "refused")
                      return { outcome: "failed", message: outcome.reason } satisfies Output
                    if (outcome.kind === "unavailable")
                      return { outcome: "unavailable", message: outcome.reason } satisfies Output
                    return {
                      outcome: "ok",
                      message: `Sent ${path.basename(filePath)} (${Math.max(1, Math.round(stat.size / 1024))} KB) to chat ${input.chat.trim()}.`,
                    } satisfies Output
                  }
                  case "download": {
                    if (gateway === undefined) return { outcome: "failed", message: OFFLINE_GATEWAY } satisfies Output
                    const scope = yield* readScope(context.sessionID)
                    if (scope === "unknown") return scopedReadRefusal(scope)!
                    const resolved = yield* resolveAccount(input.account, context.agent, scopedAccounts(scope))
                    if (resolved.account === undefined) return resolved.miss
                    const refusal = scopedReadRefusal(scope, `${resolved.account.id}:${input.chat.trim()}`)
                    if (refusal !== undefined) return refusal
                    const outcome = yield* gateway.attachment({
                      accountID: resolved.account.id,
                      chatID: input.chat.trim(),
                      messageID: input.message.trim(),
                    })
                    if (!outcome.ok) return { outcome: "failed", message: outcome.reason } satisfies Output
                    const explicit = input.path?.trim().length ? input.path.trim() : undefined
                    const written: string[] = []
                    for (const file of outcome.files) {
                      const relative =
                        explicit === undefined
                          ? path.join("downloads", file.name)
                          : outcome.files.length === 1
                            ? explicit
                            : path.join(explicit, file.name)
                      const saved = yield* containedPath(relative, {
                        readsContent: false,
                        outside: "That save path is outside this session's workspace — pick one inside it.",
                      })
                      if (!saved.ok) return { outcome: "failed", message: saved.message } satisfies Output
                      const target = saved.path
                      yield* Effect.tryPromise(async () => {
                        await Directory.ensure(path.dirname(target))
                        await fs.writeFile(target, file.data)
                      }).pipe(Effect.mapError((error) => new ToolFailure({ message: FailureCause.sentence(`Could not write ${relative}`, error) })))
                      written.push(
                        `"${file.name}" (${file.mime}, ${Math.max(1, Math.round(file.data.byteLength / 1024))} KB) to ${relative}`,
                      )
                    }
                    const missed = outcome.failed.length === 0 ? "" : ` Not fetched: ${outcome.failed.join(" ")}`
                    return {
                      outcome: "ok",
                      message: `Saved ${written.join("; ")}.${missed}`,
                    } satisfies Output
                  }
                  case "disconnect": {
                    const resolved = yield* resolveAccount(input.account, context.agent)
                    if (resolved.account === undefined) return resolved.miss
                    const listed = yield* MessengerStore.attempted(store.bindingsForSession(context.sessionID))
                    if (!listed.read) return { outcome: "unavailable", message: STORE_UNAVAILABLE } satisfies Output
                    const bindings = listed.value
                    const target =
                      input.chat === undefined
                        ? (bindings.find((binding) => binding.accountID === resolved.account.id) ?? bindings[0])
                        : bindings.find((binding) => binding.chatID === input.chat!.trim())
                    if (target === undefined)
                      return {
                        outcome: "failed",
                        message: "This session has no messenger binding to disconnect.",
                      } satisfies Output
                    yield* store.removeBinding(target.id)
                    return {
                      outcome: "ok",
                      message: `Unbound this session from chat ${target.chatID}.`,
                    } satisfies Output
                  }
                  case "moderate": {
                    if (gateway === undefined) return { outcome: "failed", message: OFFLINE_GATEWAY } satisfies Output
                    const resolved = yield* resolveAccount(input.account, context.agent)
                    if (resolved.account === undefined) return resolved.miss
                    const built = buildModerationAct(input)
                    if ("error" in built) return { outcome: "failed", message: built.error } satisfies Output
                    yield* access.check({
                      sessionID: context.sessionID,
                      agent: context.agent,
                      need: "privileged",
                      subjects: [`moderating ${resolved.account.id}:${input.chat.trim()}`],
                    })
                    const outcome = yield* gateway.moderate({
                      accountID: resolved.account.id,
                      chatID: input.chat.trim(),
                      act: built,
                    })
                    if (!outcome.ok) return { outcome: "failed", message: outcome.reason } satisfies Output
                    return { outcome: "ok", message: `Done (${input.act}).` } satisfies Output
                  }
                }
              }).pipe(
                Effect.mapError(
                  Tool.absorb((error) => `messenger failed: ${error instanceof Error ? error.message : String(error)}`),
                ),
              ),
          }),
        ),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/messenger",
  layer,
  deps: [
    ToolRegistry.node,
    MessengerStore.node,
    MessengerDrivers.node,
    Location.node,
    LocationMutation.node,
    SessionStore.node,
    Access.node,
  ],
})
