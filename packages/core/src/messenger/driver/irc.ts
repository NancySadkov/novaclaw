export * as IrcDriver from "./irc"

import { createHash } from "node:crypto"
import { Effect, Queue, Stream } from "effect"
import type { Messenger } from "@novaclaw/schema/messenger"
import { MessengerWire } from "../wire"
import type { ChatSnapshot, Connection, ConnectContext, Driver, InboundEvent } from "../driver"
import { ConnectError, SendError, withAbortSignal } from "../driver"
import { makeBoundedInboundQueue } from "./inbound-queue"


export interface IrcSocket {
  readonly send: (line: string) => Promise<void>
  readonly lines: () => Promise<readonly string[]>
  readonly close: () => Promise<void>
}

export type IrcSocketFactory = (target: {
  readonly host: string
  readonly port: number
  readonly tls: boolean
}) => Promise<IrcSocket>

const LINE_TEXT_BYTES = 400

const CAPS: Messenger.Capabilities = {
  listChats: "none", // join-by-name; seen chats accumulate from traffic
  files: { up: false, down: false },
  edits: false,
  threads: false,
  moderation: { delete: false, ban: false, kick: false, mute: false, pin: false },
  format: "plain",
  maxChars: LINE_TEXT_BYTES,
}

export interface IrcLine {
  readonly tags?: Readonly<Record<string, string>>
  readonly prefix?: string
  readonly command: string
  readonly params: readonly string[]
}

const TAG_ESCAPES: Readonly<Record<string, string>> = { ":": ";", s: " ", "\\": "\\", r: "\r", n: "\n" }

const unescapeTagValue = (raw: string): string => {
  if (!raw.includes("\\")) return raw
  let out = ""
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]
    if (char !== "\\") {
      out += char
      continue
    }
    index += 1
    const escaped = raw[index]
    if (escaped === undefined) break
    out += TAG_ESCAPES[escaped] ?? escaped
  }
  return out
}

export const parseLine = (raw: string): IrcLine | undefined => {
  let rest = raw.replace(/\r?\n$/, "")
  if (rest.length === 0) return undefined
  let tags: Record<string, string> | undefined
  if (rest.startsWith("@")) {
    const space = rest.indexOf(" ")
    if (space === -1) return undefined
    const parsed: Record<string, string> = {}
    for (const pair of rest.slice(1, space).split(";")) {
      if (pair.length === 0) continue
      const equals = pair.indexOf("=")
      const key = equals === -1 ? pair : pair.slice(0, equals)
      if (key.length === 0) continue
      parsed[key] = equals === -1 ? "" : unescapeTagValue(pair.slice(equals + 1))
    }
    tags = parsed
    rest = rest.slice(space + 1).replace(/^ +/, "")
    if (rest.length === 0) return undefined
  }
  let prefix: string | undefined
  if (rest.startsWith(":")) {
    const space = rest.indexOf(" ")
    if (space === -1) return undefined
    prefix = rest.slice(1, space)
    rest = rest.slice(space + 1)
  }
  const params: string[] = []
  let trailing: string | undefined
  const colon = rest.indexOf(" :")
  if (colon !== -1) {
    trailing = rest.slice(colon + 2)
    rest = rest.slice(0, colon)
  }
  const parts = rest.split(" ").filter((part) => part.length > 0)
  const command = parts[0]
  if (command === undefined) return undefined
  params.push(...parts.slice(1))
  if (trailing !== undefined) params.push(trailing)
  return { ...(tags === undefined ? {} : { tags }), prefix, command: command.toUpperCase(), params }
}

const FIELD_SEPARATOR = String.fromCharCode(0)

export const messageIDOf = (line: IrcLine, receivedAt: number): string => {
  const provider = line.tags?.["msgid"]
  if (provider !== undefined && provider.length > 0) return provider
  const at = line.tags?.["time"] ?? String(receivedAt)
  const digest = createHash("sha1")
    .update([at, line.prefix ?? "", line.command, ...line.params].join(FIELD_SEPARATOR))
    .digest("hex")
  return `irc-${digest.slice(0, 24)}`
}

const middleParam = (value: string): string => MessengerWire.flatten(value, "").replaceAll(" ", "").replace(/^:+/, "")

export const formatCommand = (command: string, params: readonly string[], trailing?: string): string => {
  const head = [middleParam(command), ...params.map(middleParam)].filter((part) => part.length > 0).join(" ")
  return trailing === undefined ? head : `${head} :${MessengerWire.flatten(trailing)}`
}

export const nickOf = (prefix: string | undefined): string => prefix?.split("!")[0] ?? "server"

const isChannel = (target: string): boolean => target.startsWith("#") || target.startsWith("&")

export const toInbound = (line: IrcLine, selfNick: string, messageID: string): InboundEvent | undefined => {
  if (line.command !== "PRIVMSG") return undefined
  const target = line.params[0]
  const text = line.params[1]
  if (target === undefined || text === undefined) return undefined
  if (text.charCodeAt(0) === 1) return undefined
  const sender = nickOf(line.prefix)
  const channel = isChannel(target)
  const chat: ChatSnapshot = channel
    ? { chatID: target, kind: "group", title: target, proposedAccess: "unknown" }
    : { chatID: sender, kind: "dm", title: sender, proposedAccess: "private" }
  return {
    kind: "message",
    chat,
    messageID,
    sender: {
      id: sender,
      name: sender,
      isSelf: sender.toLowerCase() === selfNick.toLowerCase(),
    },
    text,
    at: Date.now(),
  }
}

export const make = (factory: IrcSocketFactory): Driver => ({
  id: "irc",
  meta: {
    id: "irc",
    name: "IRC",
    icon: "speech-bubble",
    auth: "key",
    settings: [
      { type: "text", key: "host", message: "IRC server host", placeholder: "irc.libera.chat" },
      { type: "text", key: "port", message: "Port (6697 is the usual TLS port)", placeholder: "6697" },
      { type: "text", key: "tls", message: "Use TLS? (yes/no)", placeholder: "yes" },
      { type: "text", key: "nick", message: "Nickname the agent connects as", placeholder: "nova-agent" },
      {
        type: "text",
        key: "channels",
        message:
          "Channels to join at connect, comma-separated (a channel can also be typed by hand in the chat picker)",
        placeholder: "#novaclaw, #support",
      },
    ],
    capabilities: CAPS,
  },
  capabilities: () => CAPS,
  connect: (ctx: ConnectContext) =>
    Effect.gen(function* () {
      const host = (ctx.account.settings["host"] ?? "").trim()
      const nick = (ctx.account.settings["nick"] ?? "").trim()
      const port = Number((ctx.account.settings["port"] ?? "6697").trim() || "6697")
      const tls = (ctx.account.settings["tls"] ?? "yes").trim().toLowerCase() !== "no"
      if (host.length === 0 || nick.length === 0)
        return yield* Effect.fail(
          new ConnectError({
            reason: "This IRC account needs a server host and a nickname — fill both in Officer Settings → Messengers.",
          }),
        )
      if (!Number.isInteger(port) || port <= 0 || port > 65535)
        return yield* Effect.fail(
          new ConnectError({ reason: `"${ctx.account.settings["port"]}" is not a valid port.` }),
        )
      const channels = (ctx.account.settings["channels"] ?? "")
        .split(",")
        .map((channel) => channel.trim())
        .filter((channel) => channel.length > 0)

      const socket = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () => factory({ host, port, tls }),
          catch: (error) => new ConnectError({ reason: `Could not reach ${host}:${port} — ${String(error)}` }),
        }),
        (open) => Effect.promise(() => open.close().catch(() => undefined)),
      )
      const sendCommand = (command: string, params: readonly string[], trailing?: string) =>
        Effect.tryPromise({
          try: (signal) => withAbortSignal(signal, () => socket.send(formatCommand(command, params, trailing)), socket.close),
          catch: (error) => new ConnectError({ reason: `IRC write failed: ${String(error)}` }),
        })

      yield* sendCommand("NICK", [nick])
      const user = nick.replaceAll(/[^A-Za-z0-9]/g, "").slice(0, 10) || "novaclaw"
      yield* sendCommand("USER", [user, "0", "*"], "NovaClaw")

      const queue = yield* makeBoundedInboundQueue<InboundEvent, ConnectError>()
      let stampMs = -1
      let issued = new Set<string>()
      const disambiguate = (id: string, at: number): string => {
        if (at !== stampMs) {
          stampMs = at
          issued = new Set()
        }
        let candidate = id
        for (let nth = 2; issued.has(candidate); nth += 1) candidate = `${id}-${nth}`
        issued.add(candidate)
        return candidate
      }
      const pump = Effect.gen(function* () {
        while (true) {
          const batch = yield* Effect.tryPromise({
            try: () => socket.lines(),
            catch: (error) => new ConnectError({ reason: `IRC connection lost: ${String(error)}` }),
          })
          for (const raw of batch) {
            const line = parseLine(raw)
            if (line === undefined) continue
            switch (line.command) {
              case "PING":
                yield* sendCommand("PONG", [], line.params[0] ?? "")
                continue
              case "001": {
                if (ctx.secret !== undefined && ctx.secret.length > 0)
                  yield* sendCommand("PRIVMSG", ["NickServ"], `IDENTIFY ${ctx.secret}`)
                for (const channel of channels) yield* sendCommand("JOIN", [channel])
                continue
              }
              case "433":
                return yield* Effect.fail(
                  new ConnectError({
                    reason: `The nickname "${nick}" is already in use on ${host} — pick another in Settings.`,
                  }),
                )
              case "ERROR":
                return yield* Effect.fail(
                  new ConnectError({
                    reason: `${host} closed the connection: ${line.params.at(-1) ?? "no reason given"}`,
                  }),
                )
              case "PRIVMSG": {
                const at = Date.now()
                const derived = messageIDOf(line, at)
                const provider = line.tags?.["msgid"]
                const messageID =
                  provider !== undefined && provider.length > 0 ? derived : disambiguate(derived, at)
                const event = toInbound(line, nick, messageID)
                if (event !== undefined) yield* Queue.offer(queue, event)
                continue
              }
              default:
                continue
            }
          }
        }
      })
      yield* Effect.forkScoped(
        pump.pipe(
          Effect.catch((error) => Queue.fail(queue, error)),
          Effect.catchCause(() => Queue.shutdown(queue)),
        ),
      )

      const openedAt = Date.now()
      let sentSeq = 0
      const send = (chatID: string, message: { text?: string }) =>
        Effect.gen(function* () {
          if (message.text === undefined || message.text.length === 0) return { messageID: "0" }
          if (MessengerWire.breaksLine(message.text))
            return yield* Effect.fail(
              new SendError({
                reason: "IRC outbound text must be one line; the gateway should split it before calling the driver.",
                retryable: false,
              }),
            )
          if (chatID.trim().length === 0 || MessengerWire.breaksLine(chatID) || /[\s,]/.test(chatID))
            return yield* Effect.fail(
              new SendError({
                reason: `${MessengerWire.quote(chatID)} is not an IRC target — a channel or a nick, no spaces.`,
                retryable: false,
              }),
            )
          yield* sendCommand("PRIVMSG", [chatID], message.text).pipe(
            Effect.mapError((error) => new SendError({ reason: error.reason, retryable: true })),
          )
          sentSeq += 1
          return { messageID: `irc-out-${openedAt}-${sentSeq}` }
        })

      return {
        inbound: Stream.fromQueue(queue),
        send,
      } satisfies Connection
    }),
})

export const factory: IrcSocketFactory = async ({ host, port, tls }) => {
  let buffer = ""
  let pending: string[] = []
  let waiter: { resolve: (lines: readonly string[]) => void; reject: (error: Error) => void } | undefined
  let failed: Error | undefined
  const settle = () => {
    if (waiter === undefined) return
    if (pending.length > 0) {
      const { resolve } = waiter
      waiter = undefined
      const batch = pending
      pending = []
      resolve(batch)
      return
    }
    if (failed !== undefined) {
      const { reject } = waiter
      waiter = undefined
      reject(failed)
    }
  }
  const socket = await Bun.connect({
    hostname: host,
    port,
    ...(tls ? { tls: true } : {}),
    socket: {
      data: (_socket, data) => {
        buffer += new TextDecoder().decode(data)
        let index = buffer.indexOf("\n")
        while (index !== -1) {
          pending.push(buffer.slice(0, index + 1))
          buffer = buffer.slice(index + 1)
          index = buffer.indexOf("\n")
        }
        settle()
      },
      close: () => {
        failed ??= new Error("connection closed")
        settle()
      },
      error: (_socket, error) => {
        failed ??= error instanceof Error ? error : new Error(String(error))
        settle()
      },
    },
  })
  return {
    send: async (line) => {
      if (MessengerWire.breaksLine(line))
        throw new Error("IRC line carries an embedded terminator — build it with formatCommand")
      socket.write(`${line}\r\n`)
    },
    lines: () =>
      new Promise((resolve, reject) => {
        if (pending.length > 0) {
          const batch = pending
          pending = []
          resolve(batch)
          return
        }
        if (failed !== undefined) {
          reject(failed)
          return
        }
        waiter = { resolve, reject }
      }),
    close: async () => {
      socket.end()
    },
  }
}

export const driver: Driver = make(factory)
