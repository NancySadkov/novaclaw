export * as TelegramUserMtcute from "./telegram-user-mtcute"

import type { Messenger } from "@novaclaw/schema/messenger"
import { InstallationVersion } from "../../installation/version"
import type { ChatSnapshot } from "../driver"
import type { UserClient, UserClientConfig, UserClientFactory, UserMessage } from "./telegram-user"
import { UserClientError } from "./telegram-user"
import { INBOUND_INBOX_CAPACITY, makeInboundInbox } from "./inbound-inbox"


type MtcuteModule = typeof import("@mtcute/bun")
type MtcutePeer = import("@mtcute/bun").Peer
type MtcuteMessage = import("@mtcute/bun").Message

let loaded: Promise<MtcuteModule> | undefined

const load = (): Promise<MtcuteModule> => {
  if (typeof Bun === "undefined")
    return Promise.reject(
      new UserClientError({
        kind: "error",
        message:
          "Telegram user accounts need a Bun-run NovaClaw instance (`novaclaw serve`) — this instance is running under Node. Connect the app to a served instance instead.",
      }),
    )
  loaded ??= import("@mtcute/bun")
  return loaded
}

const errorText = (error: unknown): string => {
  if (error instanceof Error) {
    const rpc = error as { errorMessage?: unknown; text?: unknown }
    if (typeof rpc.errorMessage === "string") return rpc.errorMessage
    if (typeof rpc.text === "string") return rpc.text
    return error.message
  }
  return String(error)
}

export const classify = (error: unknown): UserClientError => {
  if (error instanceof UserClientError) return error
  const text = errorText(error)
  if (text.includes("SESSION_PASSWORD_NEEDED")) return new UserClientError({ kind: "password-needed" })
  if (/PHONE_CODE_INVALID|PHONE_CODE_EXPIRED|PHONE_CODE_EMPTY|CODE_INVALID/.test(text))
    return new UserClientError({
      kind: "bad-code",
      message: text.includes("EXPIRED")
        ? "That code expired — restart the login to get a fresh one."
        : "That code doesn't match — check it and try again.",
    })
  const flood = text.match(/FLOOD_WAIT_(\d+)/)
  if (flood !== null) return new UserClientError({ kind: "flood", seconds: Number(flood[1]) })
  if (
    /AUTH_KEY_UNREGISTERED|AUTH_KEY_DUPLICATED|SESSION_REVOKED|SESSION_EXPIRED|USER_DEACTIVATED|PHONE_NUMBER_BANNED|PHONE_NUMBER_FLOOD/.test(
      text,
    )
  )
    return new UserClientError({
      kind: "challenge",
      message: `Telegram rejected this account's session (${text}) — log in again from Officer Settings → Messengers.`,
    })
  return new UserClientError({ kind: "error", message: text })
}

const peerKind = (peer: MtcutePeer): Messenger.ChatKind =>
  peer.type === "user" ? "dm" : peer.chatType === "channel" ? "channel" : "group"

const peerAccess = (peer: MtcutePeer): Messenger.SourceAccess => (peer.type === "user" ? "private" : "unknown")

const toAttachments = (message: MtcuteMessage): UserMessage["attachments"] => {
  const media = message.media
  if (media === null || media === undefined) return undefined
  if (media.type === "document") {
    return [
      {
        id: media.fileId,
        name: media.fileName ?? "document",
        mime: media.mimeType,
        ...(typeof media.fileSize === "number" ? { size: media.fileSize } : {}),
      },
    ]
  }
  if (media.type === "photo") {
    return [
      {
        id: media.fileId,
        name: `photo-${message.id}.jpg`,
        mime: "image/jpeg",
        ...(typeof media.fileSize === "number" ? { size: media.fileSize } : {}),
      },
    ]
  }
  return undefined
}

const toUserMessage = (message: MtcuteMessage): UserMessage => {
  const replyTo = message.replyToMessage?.id ?? null
  const attachments = toAttachments(message)
  return {
    chatID: String(message.chat.id),
    chatKind: peerKind(message.chat),
    chatAccess: peerAccess(message.chat),
    chatTitle: message.chat.displayName,
    messageID: String(message.id),
    senderID: String(message.sender.id),
    senderName: message.sender.displayName,
    outgoing: message.isOutgoing,
    ...(message.text.length > 0 ? { text: message.text } : {}),
    ...(attachments === undefined ? {} : { attachments }),
    ...(replyTo === null ? {} : { replyTo: String(replyTo) }),
    at: message.date.getTime(),
  }
}

export const messageInbox = () => {
  const inbox = makeInboundInbox<UserMessage>(INBOUND_INBOX_CAPACITY, () =>
    new UserClientError({
      kind: "error",
      message: "Telegram inbound message backlog exceeded its limit; reconnecting.",
    }),
  )
  return { ...inbox, fail: (error: unknown) => inbox.fail(classify(error)) }
}

export const factory: UserClientFactory = async (config: UserClientConfig): Promise<UserClient> => {
  const mtcute = await load()
  const client = new mtcute.TelegramClient({
    apiId: config.apiId,
    apiHash: config.apiHash,
    storage: new mtcute.MemoryStorage(),
    initConnectionOptions: {
      deviceModel: "NovaClaw",
      appVersion: InstallationVersion,
    },
  })
  try {
    if (config.session !== undefined) await client.importSession(config.session)
  } catch (error) {
    await client.destroy().catch(() => undefined)
    throw classify(error)
  }

  const wrap = async <A>(run: () => Promise<A>): Promise<A> => {
    try {
      return await run()
    } catch (error) {
      throw classify(error)
    }
  }

  let selfID: string | undefined
  let listening = false
  const inbox = messageInbox()
  client.onNewMessage.add((message) => inbox.push(toUserMessage(message)))

  return {
    me: () =>
      wrap(async () => {
        const user = await client.getMe()
        selfID = String(user.id)
        if (!listening) {
          listening = true
          client.startUpdatesLoop().catch(inbox.fail)
        }
        return { id: selfID, name: user.displayName }
      }),
    sendCode: (phone) =>
      wrap(async () => {
        const sent = await client.sendCode({ phone })
        if (!("phoneCodeHash" in sent))
          throw new UserClientError({ kind: "error", message: "This session is already logged in." })
        return { phoneCodeHash: sent.phoneCodeHash, via: sent.type }
      }),
    signIn: (input) =>
      wrap(async () => {
        await client.signIn({ phone: input.phone, phoneCodeHash: input.phoneCodeHash, phoneCode: input.code })
      }),
    checkPassword: (password) =>
      wrap(async () => {
        await client.checkPassword(password)
      }),
    exportSession: () => wrap(() => client.exportSession()),
    pull: inbox.pull,
    dialogs: (limit) =>
      wrap(async () => {
        const out: ChatSnapshot[] = []
        for await (const dialog of client.iterDialogs({ limit })) {
          out.push({
            chatID: String(dialog.peer.id),
            kind: peerKind(dialog.peer),
            title: dialog.peer.displayName,
            proposedAccess: peerAccess(dialog.peer),
          })
          if (out.length >= limit) break
        }
        return out
      }),
    history: (chatID, limit) =>
      wrap(async () => {
        const peer = selfID !== undefined && chatID === selfID ? "self" : Number(chatID)
        const page = await client.getHistory(peer, { limit })
        return [...page].map(toUserMessage).reverse()
      }),
    sendText: (chatID, text) =>
      wrap(async () => {
        const peer = selfID !== undefined && chatID === selfID ? "self" : Number(chatID)
        const sent = await client.sendText(peer, text)
        return { messageID: String(sent.id) }
      }),
    sendFile: (chatID, file, caption) =>
      wrap(async () => {
        const peer = selfID !== undefined && chatID === selfID ? "self" : Number(chatID)
        const sent = await client.sendMedia(peer, {
          type: "document",
          file: file.data,
          fileName: file.name,
          fileMime: file.mime,
          ...(caption !== undefined && caption.length > 0 ? { caption } : {}),
        })
        return { messageID: String(sent.id) }
      }),
    downloadFile: (fileID) => wrap(() => client.downloadAsBuffer(fileID)),
    close: () => client.destroy().catch(() => undefined),
  }
}
