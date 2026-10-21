export * as WhatsAppBaileysSocket from "./whatsapp-baileys-socket"

import makeWASocket, {
  BufferJSON,
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  initAuthCreds,
  jidNormalizedUser,
  proto,
  type AuthenticationCreds,
  type SignalDataTypeMap,
  type WAMessage as BaileysMessage,
} from "@whiskeysockets/baileys"
import QRCode from "qrcode"
import type { ChatSnapshot } from "@novaclaw/core/messenger/driver"
import type {
  WAClient,
  WAClientConfig,
  WAClientFactory,
  WALink,
  WAMessage,
} from "@novaclaw/core/messenger/driver/whatsapp-baileys"
import { WAClientError, WhatsAppBaileysDriver } from "@novaclaw/core/messenger/driver/whatsapp-baileys"
import { INBOUND_INBOX_CAPACITY, makeInboundInbox } from "@novaclaw/core/messenger/driver/inbound-inbox"
import { makeBoundedMap } from "@novaclaw/core/messenger/driver/bounded-map"


const trace = (message: string) => console.log(`[whatsapp] ${message}`)

const silentLogger: any = {
  level: "silent",
  child: () => silentLogger,
  trace: () => {},
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
}

const makeAuthState = (saved?: string) => {
  const parsed: { creds?: AuthenticationCreds; keys?: Record<string, Record<string, unknown>> } =
    saved && saved.length > 0 ? JSON.parse(saved, BufferJSON.reviver) : {}
  const creds: AuthenticationCreds = parsed.creds ?? initAuthCreds()
  const store: Record<string, Record<string, unknown>> = parsed.keys ?? {}
  const keys = {
    get: <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
      const result: { [id: string]: SignalDataTypeMap[T] } = {}
      for (const id of ids) {
        let value = store[type]?.[id]
        if (type === "app-state-sync-key" && value) value = proto.Message.AppStateSyncKeyData.fromObject(value)
        if (value !== undefined && value !== null) result[id] = value as SignalDataTypeMap[T]
      }
      return result
    },
    set: (data: { [T in keyof SignalDataTypeMap]?: { [id: string]: SignalDataTypeMap[T] | null } }) => {
      for (const type of Object.keys(data)) {
        const bucket = (store[type] = store[type] ?? {})
        const incoming = (data as Record<string, Record<string, unknown>>)[type]!
        for (const id of Object.keys(incoming)) {
          const value = incoming[id]
          if (value === null || value === undefined) delete bucket[id]
          else bucket[id] = value
        }
      }
    },
  }
  return {
    state: { creds, keys: keys as never },
    serialize: () => JSON.stringify({ creds, keys: store }, BufferJSON.replacer),
  }
}

const textOf = (message: BaileysMessage["message"]): string | undefined =>
  message?.conversation ??
  message?.extendedTextMessage?.text ??
  message?.imageMessage?.caption ??
  message?.videoMessage?.caption ??
  message?.documentMessage?.caption ??
  undefined

export const factory: WAClientFactory = async (config: WAClientConfig): Promise<WAClient> => {
  const { state, serialize } = makeAuthState(config.session)

  let sock: ReturnType<typeof makeWASocket>
  let intentionalClose = false

  let openSettled = false
  let onOpen!: () => void
  let onOpenFail!: (error: Error) => void
  const whenOpen = new Promise<void>((resolve, reject) => {
    onOpen = () => {
      if (!openSettled) {
        openSettled = true
        resolve()
      }
    }
    onOpenFail = (error) => {
      if (!openSettled) {
        openSettled = true
        reject(error)
      }
    }
  })

  let link: WALink = {}
  let onFirstLink: ((value: WALink) => void) | undefined
  const firstLink = new Promise<WALink>((resolve) => {
    onFirstLink = resolve
  })
  let generation = 0
  const publishQr = (qr: string) => {
    const mine = ++generation
    const settle = (value: WALink) => {
      if (mine !== generation) return
      link = value
      trace(`qr #${mine}${value.qrImage === undefined ? " (render failed)" : ""}`)
      onFirstLink?.(value)
      onFirstLink = undefined
    }
    void QRCode.toDataURL(qr, { margin: 4, width: 320, errorCorrectionLevel: "L" })
      .then((qrImage) => settle({ qr, qrImage }))
      .catch(() => settle({ qr }))
  }

  let markConnecting!: () => void
  const connecting = new Promise<void>((resolve) => {
    markConnecting = resolve
  })

  const inbox = makeInboundInbox<WAMessage>(INBOUND_INBOX_CAPACITY, () =>
    new WAClientError({ kind: "error", message: "WhatsApp inbound message backlog exceeded its limit; reconnecting." }),
  )
  const seenChats = makeBoundedMap<string, ChatSnapshot>(4096)

  const selfIds = () => {
    const user = sock.user
    if (user === undefined) return undefined
    const lid = user.lid !== undefined && user.lid.length > 0 ? jidNormalizedUser(user.lid) : undefined
    return { id: jidNormalizedUser(user.id), ...(lid !== undefined ? { lid } : {}) }
  }
  const selfId = () => selfIds()?.id

  const canonical = (jid: string) => {
    const self = selfIds()
    return self === undefined ? jid : WhatsAppBaileysDriver.foldSelfAddress(jid, self)
  }

  const normalize = (message: BaileysMessage): WAMessage | undefined => {
    const raw = message.key.remoteJid ?? undefined
    if (raw === undefined || raw === "status@broadcast") return undefined
    const jid = canonical(jidNormalizedUser(raw))
    const fromMe = message.key.fromMe === true
    const text = textOf(message.message)
    const isGroup = jid.endsWith("@g.us")
    const self = selfId()
    const title = jid === self ? "Message Yourself" : (message.pushName ?? jid)
    if (!seenChats.has(jid)) {
      seenChats.set(jid, {
        chatID: jid,
        kind: isGroup ? "group" : "dm",
        title,
        ...(jid === self ? { self: true } : {}),
      })
    }
    return {
      chatID: jid,
      chatKind: isGroup ? "group" : "dm",
      chatTitle: title,
      messageID: message.key.id ?? "",
      senderID: fromMe ? (self ?? jid) : canonical(jidNormalizedUser(message.key.participant ?? raw)),
      senderName: message.pushName ?? message.key.participant ?? jid,
      outgoing: fromMe,
      ...(text !== undefined && text.length > 0 ? { text } : {}),
      at: (Number(message.messageTimestamp) || Math.floor(Date.now() / 1000)) * 1000,
    }
  }

  const version = await fetchLatestBaileysVersion()
    .then((info) => info.version)
    .catch(() => undefined)

  let sequence = 0

  const createSocket = () => {
    const mine = ++sequence
    const current = () => mine === sequence
    const socket = makeWASocket({
      auth: state,
      browser: Browsers.ubuntu("Chrome"),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      logger: silentLogger,
      ...(version ? { version } : {}),
    })
    socket.ev.on("creds.update", () => {
      /* creds mutate in place; serialize() reads the live object — nothing to persist here */
    })
    socket.ev.on("connection.update", (update) => {
      if (!current()) return
      if (update.connection === "connecting") markConnecting()
      if (update.qr !== undefined) publishQr(update.qr)
      if (update.connection === "open") {
        const self = selfIds()
        trace(`linked as ${self?.id ?? "?"}${self?.lid !== undefined ? ` (lid ${self.lid})` : " (no lid)"}`)
        onOpen()
      }
      if (update.connection === "close") {
        if (intentionalClose) return
        const statusCode = (update.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output
          ?.statusCode
        if (statusCode === DisconnectReason.loggedOut) {
          const error = new WAClientError({ kind: "logged-out" })
          onOpenFail(error)
          inbox.fail(error)
        } else {
          trace(`close (${statusCode ?? "?"}) → reconnecting`)
          recreate(
            statusCode === DisconnectReason.restartRequired ? 0 : statusCode === DisconnectReason.timedOut ? 250 : 1500,
          )
        }
      }
    })
    socket.ev.on("messages.upsert", (event) => {
      if (!current()) return
      if (event.type !== "notify") return
      for (const message of event.messages) {
        const normalized = normalize(message)
        if (normalized !== undefined) inbox.push(normalized)
      }
    })
    return socket
  }

  const recreate = (delayMs: number) => {
    sequence++
    try {
      sock.end(undefined)
    } catch {
      /* already down */
    }
    const spawn = () => {
      if (intentionalClose) return
      sock = createSocket()
      trace("reconnected")
    }
    if (delayMs <= 0) spawn()
    else setTimeout(spawn, delayMs).unref?.()
  }

  sock = createSocket()

  return {
    me: async () => {
      await whenOpen
      const user = sock.user
      if (user === undefined)
        throw new WAClientError({ kind: "error", message: "WhatsApp did not report the linked account." })
      return { id: jidNormalizedUser(user.id), name: user.name ?? user.id }
    },
    startLink: async (phone) => {
      if (phone !== undefined && phone.length > 0) {
        await Promise.race([connecting, new Promise<void>((resolve) => setTimeout(resolve, 4000))])
        const digits = phone.replace(/[^0-9]/g, "")
        const code = await sock.requestPairingCode(digits)
        link = { pairingCode: code }
        return link
      }
      return firstLink
    },
    currentLink: () => link,
    waitForOpen: () => whenOpen,
    exportAuth: async () => serialize(),
    pull: inbox.pull,
    chats: async (limit) => {
      const self = selfId()
      const list = [...seenChats.values()]
      if (self !== undefined && !seenChats.has(self))
        list.unshift({ chatID: self, kind: "dm", title: "Message Yourself", self: true })
      return list.slice(0, Math.max(1, limit))
    },
    history: async () => [], // v7 dropped the in-memory store; on-demand history is a later cut
    sendText: async (chatID, text) => {
      const result = await sock.sendMessage(chatID, { text })
      return { messageID: result?.key?.id ?? "0" }
    },
    sendFile: async (chatID, file, caption) => {
      const result = await sock.sendMessage(chatID, {
        document: Buffer.from(file.data),
        mimetype: file.mime,
        fileName: file.name,
        ...(caption !== undefined && caption.length > 0 ? { caption } : {}),
      })
      return { messageID: result?.key?.id ?? "0" }
    },
    downloadFile: async () => {
      throw new WAClientError({ kind: "error", message: "WhatsApp media download isn't wired yet (text-first cut)." })
    },
    close: async () => {
      intentionalClose = true
      try {
        await sock.end(undefined)
      } catch {
        /* already down */
      }
    },
  }
}
