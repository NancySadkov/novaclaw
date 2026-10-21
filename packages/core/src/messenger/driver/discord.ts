export * as DiscordDriver from "./discord"

import { Duration, Effect, Queue, Schema, Stream } from "effect"
import { Messenger } from "@novaclaw/schema/messenger"
import { Log } from "@novaclaw/schema/log"
import type {
  ChatSnapshot,
  Connection,
  ConnectContext,
  Driver,
  FileRef,
  HistoryEntry,
  InboundEvent,
  ModerationAct,
  OutboundFile,
} from "../driver"
import { ConnectError, FileError, ModerationError, SendError } from "../driver"
import { createOverflowTerminatingHandler, INBOUND_QUEUE_CAPACITY, makeBoundedInboundQueue } from "./inbound-queue"
import { makeBoundedMap } from "./bounded-map"


const API_BASE = "https://discord.com/api/v10"
const GATEWAY_URL = "wss://gateway.discord.gg/?v=10&encoding=json"
const INTENTS = 1 | 512 | 4096 | 32768

const CHANNEL_TEXT = 0
const CHANNEL_ANNOUNCEMENT = 5
const CHANNEL_FORUM = 15
const CHANNEL_MEDIA = 16
const THREAD_TYPES = new Set([10, 11, 12])
const LISTABLE_TYPES = new Set([CHANNEL_TEXT, CHANNEL_ANNOUNCEMENT, CHANNEL_FORUM, CHANNEL_MEDIA])

const chatKindOf = (type: number | undefined, dm: boolean): Messenger.ChatKind => {
  if (dm) return "dm"
  if (type !== undefined && THREAD_TYPES.has(type)) return "thread"
  return "channel"
}

const proposeAccess = (dm: boolean): Messenger.SourceAccess => (dm ? "private" : "unknown")

const CAPS: Messenger.Capabilities = {
  listChats: "full", // guilds → text channels; DMs join via the seen-cache
  files: { up: true, down: true, maxBytes: 8_000_000 },
  edits: true,
  threads: true,
  moderation: { delete: true, ban: true, kick: true, mute: true, pin: true, lock: true, approve: false },
  format: "markdown",
  maxChars: 2000,
}

const Frame = Schema.Struct({
  op: Schema.Number,
  s: Schema.optional(Schema.NullOr(Schema.Number)),
  t: Schema.optional(Schema.NullOr(Schema.String)),
  d: Schema.optional(Schema.Unknown),
})
const Hello = Schema.Struct({ heartbeat_interval: Schema.Number })
const Ready = Schema.Struct({
  session_id: Schema.String,
  resume_gateway_url: Schema.optional(Schema.String),
  user: Schema.Struct({ id: Schema.String, username: Schema.optional(Schema.String) }),
})
const Author = Schema.Struct({
  id: Schema.String,
  username: Schema.optional(Schema.String),
  global_name: Schema.optional(Schema.NullOr(Schema.String)),
})
const Attachment = Schema.Struct({
  id: Schema.String,
  filename: Schema.String,
  size: Schema.optional(Schema.Number),
  url: Schema.String,
  content_type: Schema.optional(Schema.String),
})
const MessageCreate = Schema.Struct({
  id: Schema.String,
  channel_id: Schema.String,
  guild_id: Schema.optional(Schema.String),
  author: Author,
  content: Schema.optional(Schema.String),
  attachments: Schema.optional(Schema.Array(Attachment)),
  referenced_message: Schema.optional(Schema.NullOr(Schema.Struct({ id: Schema.String }))),
  timestamp: Schema.optional(Schema.String),
})
const Me = Schema.Struct({ id: Schema.String, username: Schema.optional(Schema.String) })
const Guild = Schema.Struct({ id: Schema.String, name: Schema.String })
const Channel = Schema.Struct({
  id: Schema.String,
  type: Schema.Number,
  name: Schema.optional(Schema.NullOr(Schema.String)),
  parent_id: Schema.optional(Schema.NullOr(Schema.String)),
})
const ActiveThreads = Schema.Struct({ threads: Schema.Array(Channel) })
const SentMessage = Schema.Struct({ id: Schema.String })

const decodeFrame = Schema.decodeUnknownOption(Frame)
const decodeHello = Schema.decodeUnknownOption(Hello)
const decodeReady = Schema.decodeUnknownOption(Ready)
const decodeMessageCreate = Schema.decodeUnknownOption(MessageCreate)
const decodeMe = Schema.decodeUnknownOption(Me)
const decodeGuilds = Schema.decodeUnknownOption(Schema.Array(Guild))
const decodeChannels = Schema.decodeUnknownOption(Schema.Array(Channel))
const decodeChannel = Schema.decodeUnknownOption(Channel)
const decodeActiveThreads = Schema.decodeUnknownOption(ActiveThreads)
const decodeSent = Schema.decodeUnknownOption(SentMessage)
const decodeMessages = Schema.decodeUnknownOption(Schema.Array(MessageCreate))
const BACKFILL_PAGE = 100
const CURSOR_FLUSH_MESSAGES = 25
const CURSOR_FLUSH_MS = 1_000

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

export interface DiscordSocket {
  readonly send: (data: string) => void
  readonly close: () => void
}
export type DiscordSocketFactory = (
  url: string,
  handlers: {
    readonly onMessage: (data: string) => void
    readonly onClose: (reason: string) => void
  },
) => Promise<DiscordSocket>

type GatewayFrame = { kind: "frame"; data: string } | { kind: "closed"; reason: string }

export interface Cursor {
  readonly sessionID: string
  readonly seq: number
  readonly resumeURL?: string
}

export const readCursor = (value: unknown): Cursor | undefined => {
  if (typeof value !== "object" || value === null) return undefined
  const { sessionID, seq, resumeURL } = value as Record<string, unknown>
  if (typeof sessionID !== "string" || typeof seq !== "number") return undefined
  return { sessionID, seq, ...(typeof resumeURL === "string" ? { resumeURL } : {}) }
}

export const readAnchors = (value: unknown): Record<string, string> => {
  if (typeof value !== "object" || value === null) return {}
  const anchors = (value as Record<string, unknown>)["anchors"]
  if (typeof anchors !== "object" || anchors === null) return {}
  const out: Record<string, string> = {}
  for (const [channelID, messageID] of Object.entries(anchors))
    if (typeof messageID === "string") out[channelID] = messageID
  return out
}

const authorName = (author: typeof Author.Type): string => author.global_name ?? author.username ?? author.id

export interface ChannelMeta {
  readonly title?: string
  readonly type?: number
  readonly parentID?: string
}

export const toInbound = (
  message: typeof MessageCreate.Type,
  selfID: string | undefined,
  channel: ChannelMeta | undefined,
): InboundEvent => {
  const dm = message.guild_id === undefined
  const chat: ChatSnapshot = {
    chatID: message.channel_id,
    kind: chatKindOf(channel?.type, dm),
    title: channel?.title ?? (dm ? authorName(message.author) : `#${message.channel_id}`),
    ...(channel?.parentID === undefined ? {} : { parentID: channel.parentID }),
    proposedAccess: proposeAccess(dm),
  }
  const attachments: FileRef[] | undefined =
    message.attachments === undefined || message.attachments.length === 0
      ? undefined
      : message.attachments.map((attachment) => ({
          id: attachment.url,
          name: attachment.filename,
          ...(attachment.content_type === undefined ? {} : { mime: attachment.content_type }),
          ...(attachment.size === undefined ? {} : { size: attachment.size }),
        }))
  return {
    kind: "message",
    chat,
    messageID: message.id,
    sender: {
      id: message.author.id,
      name: authorName(message.author),
      isSelf: selfID !== undefined && message.author.id === selfID,
    },
    ...(message.content !== undefined && message.content.length > 0 ? { text: message.content } : {}),
    ...(attachments === undefined ? {} : { attachments }),
    ...(message.referenced_message == null ? {} : { replyTo: message.referenced_message.id }),
    at: message.timestamp !== undefined ? Date.parse(message.timestamp) || Date.now() : Date.now(),
  }
}

export const make = (fetchImpl: FetchLike, socketFactory: DiscordSocketFactory): Driver => ({
  id: "discord",
  meta: {
    id: "discord",
    name: "Discord (bot)",
    icon: "speech-bubble",
    auth: "key",
    settings: [],
    setup: {
      url: "https://discord.com/developers/applications",
      urlLabel: "Open the Discord Developer Portal",
      steps: [
        "Press New Application, give it the name your users will see, and accept the terms.",
        "Open Bot in the left sidebar, press Reset Token, and copy the token into the field below — Discord shows it only once.",
        "Still on Bot, switch ON Message Content Intent (under Privileged Gateway Intents). Without it your bot receives every message EMPTY and will look like it is ignoring people.",
        "Recommended: switch OFF Public Bot so only you can add it. If Discord refuses to save, first set Installation → Install Link to None, then try again.",
        "Open OAuth2 → URL Generator: tick the scope bot, choose Integration Type Guild Install, then tick View Channels, Send Messages, Send Messages in Threads and Read Message History. For moderation duty add Manage Messages, Moderate Members, Kick Members and Ban Members.",
        "Open the URL it builds at the bottom, pick your server, and confirm. The bot appears in your member list — offline until you finish here.",
        "Paste the token below and save. Then open a chat's Tuning → Remote chat to point NovaClaw at the channel it should work in.",
      ],
    },
    capabilities: CAPS,
  },
  capabilities: () => CAPS,
  connect: (ctx: ConnectContext) =>
    Effect.gen(function* () {
      const token = ctx.secret
      if (token === undefined || token.length === 0)
        return yield* Effect.fail(new ConnectError({ reason: "No bot token — add one in Officer Settings → Messengers." }))

      const rest = (route: string, init?: RequestInit) =>
        Effect.tryPromise({
          try: async (signal) => {
            const response = await fetchImpl(`${API_BASE}${route}`, {
              ...init,
              signal,
              headers: { Authorization: `Bot ${token}`, ...(init?.headers ?? {}) },
            })
            return { status: response.status, body: (await response.json().catch(() => undefined)) as unknown }
          },
          catch: (error) => new ConnectError({ reason: `Discord ${route} failed: ${String(error)}` }),
        })

      const meResponse = yield* rest("/users/@me")
      if (meResponse.status === 401 || meResponse.status === 403)
        return yield* Effect.fail(
          new ConnectError({ reason: "Discord rejected this bot token — check it in Officer Settings → Messengers." }),
        )
      const me = decodeMe(meResponse.body)
      const selfID = me._tag === "Some" ? me.value.id : undefined

      const channelMeta = makeBoundedMap<string, ChannelMeta>(4096)
      const describeChannel = (channelID: string, dm: boolean) =>
        Effect.gen(function* () {
          if (dm) return undefined
          const known = channelMeta.get(channelID)
          if (known !== undefined) return known
          const response = yield* rest(`/channels/${channelID}`).pipe(Effect.orElseSucceed(() => undefined))
          const channel = response === undefined ? undefined : decodeChannel(response.body)
          if (channel === undefined || channel._tag === "None") return undefined
          const label =
            channel.value.name == null
              ? undefined
              : THREAD_TYPES.has(channel.value.type)
                ? channel.value.name
                : `#${channel.value.name}`
          const meta: ChannelMeta = {
            ...(label === undefined ? {} : { title: label }),
            type: channel.value.type,
            ...(channel.value.parent_id == null ? {} : { parentID: channel.value.parent_id }),
          }
          channelMeta.set(channelID, meta)
          return meta
        })

      const queue = yield* makeBoundedInboundQueue<InboundEvent, ConnectError>()
      const rawCursor = yield* ctx.cursor.get().pipe(Effect.orElseSucceed(() => undefined))
      const stored = readCursor(rawCursor)
      const anchors = makeBoundedMap<string, string>(4096)
      for (const [channelID, messageID] of Object.entries(readAnchors(rawCursor))) anchors.set(channelID, messageID)
      let session: Cursor | undefined = stored
      let seq = stored?.seq ?? 0
      let acked = true

      const delivered = new Set<string>()
      const deliveredOrder: string[] = []
      const deliverOnce = (messageID: string): boolean => {
        if (delivered.has(messageID)) return false
        delivered.add(messageID)
        deliveredOrder.push(messageID)
        if (deliveredOrder.length > 2000) {
          const evicted = deliveredOrder.shift()
          if (evicted !== undefined) delivered.delete(evicted)
        }
        return true
      }

      const socketHolder: { current?: DiscordSocket } = {}
      const sendFrame = (frame: unknown) => Effect.sync(() => socketHolder.current?.send(JSON.stringify(frame)))

      const frames = yield* makeBoundedInboundQueue<GatewayFrame, ConnectError>(INBOUND_QUEUE_CAPACITY)
      const offerFrame = createOverflowTerminatingHandler<GatewayFrame>(
        (frame) => Queue.offerUnsafe(frames, frame),
        () => {
          Effect.runFork(
            Queue.fail(frames, new ConnectError({ reason: "Discord gateway event backlog exceeded its limit; reconnecting." })),
          )
          socketHolder.current?.close()
        },
      )
      const url = session?.resumeURL ?? GATEWAY_URL
      socketHolder.current = yield* Effect.tryPromise({
        try: () =>
          socketFactory(url, {
            onMessage: (data) => offerFrame({ kind: "frame", data }),
            onClose: (reason) => offerFrame({ kind: "closed", reason }),
          }),
        catch: (error) => new ConnectError({ reason: `Could not reach the Discord gateway: ${String(error)}` }),
      })
      yield* Effect.addFinalizer(() => Effect.sync(() => socketHolder.current?.close()))

      const heartbeat = (intervalMs: number) =>
        Effect.gen(function* () {
          while (true) {
            yield* Effect.sleep(Duration.millis(intervalMs))
            if (!acked) {
              yield* Queue.offer(frames, { kind: "closed", reason: "heartbeat ack missed" })
              return
            }
            acked = false
            yield* sendFrame({ op: 1, d: seq === 0 ? null : seq })
          }
        })

      let cursorDirty = false
      let liveMessagesSinceCursor = 0
      let lastCursorPersistAt = 0
      const persistCursor = Effect.suspend(() =>
        cursorDirty
          ? Effect.sync(() => {
              cursorDirty = false
              liveMessagesSinceCursor = 0
              lastCursorPersistAt = Date.now()
            }).pipe(
              Effect.andThen(
                ctx.cursor
                  .set({
                    ...(session === undefined
                      ? {}
                      : {
                          sessionID: session.sessionID,
                          seq,
                          ...(session.resumeURL === undefined ? {} : { resumeURL: session.resumeURL }),
                        }),
                    anchors: Object.fromEntries(anchors),
                  })
                  .pipe(Effect.ignore),
              ),
            )
          : Effect.void,
      )

      const persistLiveCursorIfDue = Effect.suspend(() => {
        liveMessagesSinceCursor += 1
        return liveMessagesSinceCursor >= CURSOR_FLUSH_MESSAGES || Date.now() - lastCursorPersistAt >= CURSOR_FLUSH_MS
          ? persistCursor
          : Effect.void
      })
      yield* Effect.addFinalizer(() => persistCursor)

      const deliver = (message: typeof MessageCreate.Type, meta: ChannelMeta | undefined) =>
        Effect.gen(function* () {
          if (anchors.get(message.channel_id) !== message.id) {
            anchors.set(message.channel_id, message.id)
            cursorDirty = true
          }
          if (!deliverOnce(message.id)) return
          yield* Queue.offer(queue, toInbound(message, selfID, meta))
        })

      const backfill = Effect.gen(function* () {
        for (const [channelID, afterID] of [...anchors.entries()]) {
          const response = yield* rest(`/channels/${channelID}/messages?after=${afterID}&limit=${BACKFILL_PAGE}`).pipe(
            Effect.orElseSucceed(() => undefined),
          )
          if (response === undefined || response.status >= 400) continue
          const decoded = decodeMessages(response.body)
          if (decoded._tag === "None" || decoded.value.length === 0) continue
          const meta = yield* describeChannel(channelID, false)
          for (const message of [...decoded.value].reverse()) yield* deliver(message, meta)
          yield* persistCursor
          if (decoded.value.length >= BACKFILL_PAGE)
            yield* Log.event("messenger.discord.backfill.truncated", {
              "messenger.limit": BACKFILL_PAGE,
              "messenger.chat": channelID,
            })
        }
      })
      if (stored === undefined && anchors.size > 0)
        yield* Effect.forkScoped(backfill.pipe(Effect.catchCause(() => Effect.void)))

      const pump = Effect.gen(function* () {
        while (true) {
          const item = yield* Queue.take(frames)
          if (item.kind === "closed")
            return yield* Effect.fail(new ConnectError({ reason: `Discord gateway closed: ${item.reason}` }))
          const frame = decodeFrame(JSON.parse(item.data) as unknown)
          if (frame._tag === "None") continue
          const { op, d, t } = frame.value
          if (typeof frame.value.s === "number" && frame.value.s !== seq) {
            seq = frame.value.s
            cursorDirty = true
          }
          switch (op) {
            case 10: {
              const hello = decodeHello(d)
              if (hello._tag === "Some")
                yield* Effect.forkScoped(heartbeat(hello.value.heartbeat_interval).pipe(Effect.ignore))
              acked = true
              if (session !== undefined) {
                yield* sendFrame({ op: 6, d: { token, session_id: session.sessionID, seq } })
              } else {
                yield* sendFrame({
                  op: 2,
                  d: {
                    token,
                    intents: INTENTS,
                    properties: { os: "novaclaw", browser: "novaclaw", device: "novaclaw" },
                  },
                })
              }
              continue
            }
            case 1:
              yield* sendFrame({ op: 1, d: seq === 0 ? null : seq })
              continue
            case 11:
              acked = true
              continue
            case 7:
              return yield* Effect.fail(new ConnectError({ reason: "Discord asked to reconnect (resumable)" }))
            case 9:
              session = undefined
              cursorDirty = true
              yield* persistCursor
              return yield* Effect.fail(new ConnectError({ reason: "Discord session invalidated — re-identifying" }))
            case 0: {
              if (t === "READY") {
                const ready = decodeReady(d)
                if (ready._tag === "Some") {
                  session = {
                    sessionID: ready.value.session_id,
                    seq,
                    ...(ready.value.resume_gateway_url === undefined
                      ? {}
                      : { resumeURL: ready.value.resume_gateway_url }),
                  }
                  cursorDirty = true
                  yield* persistCursor
                }
                continue
              }
              if (t === "MESSAGE_CREATE") {
                const message = decodeMessageCreate(d)
                if (message._tag === "Some") {
                  const meta = yield* describeChannel(message.value.channel_id, message.value.guild_id === undefined)
                  yield* deliver(message.value, meta)
                  yield* persistLiveCursorIfDue
                }
                continue
              }
              continue
            }
            default:
              continue
          }
        }
      })
      yield* Effect.forkScoped(
        pump.pipe(
          Effect.catch((error) => Queue.fail(queue, error)),
          Effect.catchCause(() => Queue.shutdown(queue)),
        ),
      )

      const send = (chatID: string, message: { text?: string; file?: OutboundFile; replyTo?: string }) =>
        Effect.gen(function* () {
          const reference =
            message.replyTo === undefined
              ? {}
              : { message_reference: { message_id: message.replyTo, fail_if_not_exists: false } }
          const post = (body: RequestInit) =>
            rest(`/channels/${chatID}/messages`, { method: "POST", ...body }).pipe(
              Effect.mapError((error) => new SendError({ reason: error.reason, retryable: true })),
              Effect.flatMap((response) =>
                response.status >= 400
                  ? Effect.fail(
                      new SendError({
                        reason: `Discord refused the message (${response.status}${
                          typeof (response.body as { message?: unknown })?.message === "string"
                            ? `: ${(response.body as { message: string }).message}`
                            : ""
                        })`,
                        retryable: response.status === 429 || response.status >= 500,
                      }),
                    )
                  : Effect.succeed(response),
              ),
            )
          if (message.file !== undefined) {
            const form = new FormData()
            form.set(
              "payload_json",
              JSON.stringify({
                ...(message.text !== undefined && message.text.length > 0
                  ? { content: message.text.slice(0, 2000) }
                  : {}),
                ...reference,
              }),
            )
            form.set(
              "files[0]",
              new Blob([message.file.data as BlobPart], { type: message.file.mime }),
              message.file.name,
            )
            const response = yield* post({ body: form })
            const sent = decodeSent(response.body)
            return { messageID: sent._tag === "Some" ? sent.value.id : "0" }
          }
          if (message.text === undefined || message.text.length === 0) return { messageID: "0" }
          const response = yield* post({
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ content: message.text, ...reference }),
          })
          const sent = decodeSent(response.body)
          return { messageID: sent._tag === "Some" ? sent.value.id : "0" }
        })

      const history = (chatID: string, limit: number) =>
        Effect.gen(function* () {
          const want = Math.min(Math.max(1, Math.trunc(limit)), 100)
          const response = yield* rest(`/channels/${chatID}/messages?limit=${want}`)
          if (response.status >= 400)
            return yield* Effect.fail(
              new ConnectError({
                reason:
                  response.status === 403
                    ? `Discord denied reading channel ${chatID} (the bot needs View Channel + Read Message History there).`
                    : `Discord history for ${chatID} failed: HTTP ${response.status}`,
              }),
            )
          const decoded = decodeMessages(response.body)
          if (decoded._tag === "None") return [] as HistoryEntry[]
          return [...decoded.value].reverse().map(
            (message): HistoryEntry => ({
              messageID: message.id,
              senderID: message.author.id,
              senderName: authorName(message.author),
              outgoing: selfID !== undefined && message.author.id === selfID,
              ...(message.content === undefined || message.content === "" ? {} : { text: message.content }),
              at: message.timestamp === undefined ? 0 : Date.parse(message.timestamp),
            }),
          )
        })

      const listChats = () =>
        Effect.gen(function* () {
          const out: ChatSnapshot[] = []
          const guildsResponse = yield* rest("/users/@me/guilds")
          const guilds = decodeGuilds(guildsResponse.body)
          if (guilds._tag === "None") return out
          for (const guild of guilds.value.slice(0, 20)) {
            const channelsResponse = yield* rest(`/guilds/${guild.id}/channels`).pipe(
              Effect.orElseSucceed(() => undefined),
            )
            const channels = channelsResponse === undefined ? undefined : decodeChannels(channelsResponse.body)
            if (channels !== undefined && channels._tag === "Some")
              for (const channel of channels.value) {
                if (!LISTABLE_TYPES.has(channel.type) || channel.name == null) continue
                const kind = chatKindOf(channel.type, false)
                const what = channel.type === CHANNEL_FORUM || channel.type === CHANNEL_MEDIA ? " · forum" : ""
                channelMeta.set(channel.id, {
                  title: `#${channel.name}`,
                  type: channel.type,
                  ...(channel.parent_id == null ? {} : { parentID: channel.parent_id }),
                })
                out.push({
                  chatID: channel.id,
                  kind,
                  title: `#${channel.name} (${guild.name}${what})`,
                  proposedAccess: proposeAccess(false),
                })
              }
            const threadsResponse = yield* rest(`/guilds/${guild.id}/threads/active`).pipe(
              Effect.orElseSucceed(() => undefined),
            )
            const threads = threadsResponse === undefined ? undefined : decodeActiveThreads(threadsResponse.body)
            if (threads === undefined || threads._tag === "None") continue
            for (const thread of threads.value.threads) {
              if (thread.name == null) continue
              const parentID = thread.parent_id ?? undefined
              const parent = parentID === undefined ? undefined : channelMeta.get(parentID)?.title
              channelMeta.set(thread.id, {
                title: thread.name,
                type: thread.type,
                ...(parentID === undefined ? {} : { parentID }),
              })
              out.push({
                chatID: thread.id,
                kind: "thread",
                title: `${thread.name} (${parent === undefined ? guild.name : `${parent} · ${guild.name}`})`,
                ...(parentID === undefined ? {} : { parentID }),
                proposedAccess: proposeAccess(false),
              })
            }
          }
          return out
        })

      const downloadFile = (ref: FileRef) =>
        Effect.tryPromise({
          try: () =>
            fetchImpl(ref.id).then(async (response) => {
              if (!response.ok) throw new Error(`HTTP ${response.status}`)
              return new Uint8Array(await response.arrayBuffer())
            }),
          catch: (error) => new FileError({ reason: `Discord attachment download failed: ${String(error)}` }),
        })

      const moderate = (chatID: string, act: ModerationAct) =>
        Effect.gen(function* () {
          const call = (route: string, init: RequestInit) =>
            rest(route, init).pipe(
              Effect.mapError((error) => new ModerationError({ reason: error.reason })),
              Effect.flatMap((response) =>
                response.status >= 400
                  ? Effect.fail(
                      new ModerationError({
                        reason: `Discord refused (${response.status}${
                          typeof (response.body as { message?: unknown })?.message === "string"
                            ? `: ${(response.body as { message: string }).message}`
                            : ""
                        })`,
                      }),
                    )
                  : Effect.void,
              ),
            )
          const guildID = Effect.gen(function* () {
            const response = yield* rest(`/channels/${chatID}`).pipe(
              Effect.mapError((error) => new ModerationError({ reason: error.reason })),
            )
            const gid = (response.body as { guild_id?: unknown })?.guild_id
            if (typeof gid !== "string")
              return yield* Effect.fail(
                new ModerationError({ reason: "That chat isn't in a server — ban/kick/mute need a server channel." }),
              )
            return gid
          })
          switch (act.act) {
            case "delete":
              return yield* call(`/channels/${chatID}/messages/${act.messageID}`, { method: "DELETE" })
            case "pin":
              return yield* call(`/channels/${chatID}/pins/${act.messageID}`, { method: "PUT" })
            case "ban": {
              if (act.durationDays !== undefined)
                return yield* Effect.fail(
                  new ModerationError({
                    reason:
                      "Discord has no temporary ban — ban permanently, or time the member out (mute) for a while instead.",
                  }),
                )
              const purge =
                act.purgeSeconds === undefined
                  ? undefined
                  : Math.max(0, Math.min(Math.floor(act.purgeSeconds), 7 * 24 * 3600))
              return yield* call(`/guilds/${yield* guildID}/bans/${act.userID}`, {
                method: "PUT",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(purge === undefined ? {} : { delete_message_seconds: purge }),
              })
            }
            case "kick":
              return yield* call(`/guilds/${yield* guildID}/members/${act.userID}`, { method: "DELETE" })
            case "lock":
              return yield* call(`/channels/${chatID}`, {
                method: "PATCH",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ locked: true }),
              })
            case "approve":
              return yield* Effect.fail(
                new ModerationError({ reason: "Discord has no approval queue — messages are live until deleted." }),
              )
            case "mute": {
              const seconds = Math.max(1, Math.min(act.seconds ?? 600, 28 * 24 * 3600))
              const until = new Date(Date.now() + seconds * 1000).toISOString()
              return yield* call(`/guilds/${yield* guildID}/members/${act.userID}`, {
                method: "PATCH",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ communication_disabled_until: until }),
              })
            }
          }
        })

      return {
        inbound: Stream.fromQueue(queue),
        send,
        listChats,
        history,
        downloadFile,
        moderate,
      } satisfies Connection
    }),
})

export const socketFactory: DiscordSocketFactory = async (url, handlers) => {
  const socket = new WebSocket(url)
  socket.addEventListener("message", (event) => {
    if (typeof event.data === "string") handlers.onMessage(event.data)
  })
  socket.addEventListener("close", (event) => handlers.onClose(`code ${event.code}`))
  socket.addEventListener("error", () => handlers.onClose("socket error"))
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true })
    socket.addEventListener("error", () => reject(new Error("websocket connect failed")), { once: true })
  })
  return {
    send: (data) => socket.send(data),
    close: () => socket.close(),
  }
}

export const driver: Driver = make((url, init) => fetch(url, init), socketFactory)
