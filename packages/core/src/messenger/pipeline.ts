export * as MessengerPipeline from "./pipeline"

import type { Messenger } from "@novaclaw/schema/messenger"
import type { Origin } from "@novaclaw/schema/prompt"
import type { InboundEvent } from "./driver"
import { escapeRegExp as escapeRegex } from "@novaclaw/schema/text"


export const chatKey = (accountID: Messenger.AccountID, chatID: string): string => `${accountID}:${chatID}`

export const origin = (
  event: Extract<InboundEvent, { kind: "message" }>,
  driverID: string,
  accountID: string,
  trust: Messenger.Trust,
): Origin =>
  ({
    via: "messenger",
    driver: driverID,
    accountID,
    chatID: event.chat.chatID,
    chatKind: event.chat.kind,
    ...(event.chat.title === undefined ? {} : { chatTitle: event.chat.title }),
    senderID: event.sender.id,
    senderName: event.sender.name,
    messageID: event.messageID,
    ...(event.replyTo === undefined ? {} : { replyTo: event.replyTo }),
    trust,
    at: event.at,
  }) satisfies Origin

export const renderSessions = (
  sessions: ReadonlyArray<{ readonly id: string; readonly title?: string; readonly agent?: string }>,
): { text: string; ids: string[] } => {
  if (sessions.length === 0)
    return { text: "No sessions yet. Create one in the NovaClaw app, then /use its number here.", ids: [] }
  const shown = sessions.slice(0, 20)
  const lines = shown.map((session, index) => {
    const label = session.title?.trim() || session.id
    const agent = session.agent ? ` · ${session.agent}` : ""
    return `${index + 1}. ${label}${agent}`
  })
  return {
    text: `Your sessions:\n${lines.join("\n")}\n\nReply /use <number> to drive one from here.`,
    ids: shown.map((session) => session.id),
  }
}

export const DEFAULT_ADDRESS = "Nova"


export const addressed = (text: string, address: string): string | undefined => {
  const name = address.trim() || DEFAULT_ADDRESS
  const match = text.match(new RegExp(`^\\s*${escapeRegex(name)}\\s*[,:]\\s*`, "i"))
  if (match === null) return undefined
  const prompt = text.slice(match[0].length).trim()
  return prompt.length > 0 ? prompt : undefined
}


export const DISPATCH_KEY = "messengerDispatch"

export interface DispatchTarget {
  readonly accountID: string
  readonly chatID: string
}

export const dispatchMetadata = (target: DispatchTarget): Record<string, unknown> => ({
  [DISPATCH_KEY]: { accountID: target.accountID, chatID: target.chatID },
})

export const dispatchTarget = (
  metadata: { readonly [key: string]: unknown } | undefined,
): DispatchTarget | undefined => {
  const raw = metadata?.[DISPATCH_KEY]
  if (typeof raw !== "object" || raw === null) return undefined
  const { accountID, chatID } = raw as { readonly [key: string]: unknown }
  return typeof accountID === "string" && typeof chatID === "string" ? { accountID, chatID } : undefined
}

export const dispatchTitle = (task: string): string => {
  const flat = task.replaceAll(/\s+/g, " ").trim()
  return flat.length <= 64 ? flat : `${flat.slice(0, 63).trimEnd()}…`
}

export const DISPATCH_ACK = "🚀 On it — I'll report back here when it's done."

export const DISPATCH_ACK_DELAY_MS = 6_000

export const dispatchDoneNeeded = (result: string, lastRelayed: string | undefined, didWork: boolean): boolean => {
  const flat = (text: string) => text.replaceAll(/\s+/g, " ").trim()
  const body = flat(result)
  const seen = lastRelayed === undefined ? undefined : flat(lastRelayed)
  if (seen === undefined) return true
  if (!didWork) return false
  if (body.length === 0) return false
  return body !== seen && !seen.includes(body)
}

export const NARRATION_SETTLE_MS = 2_500

export const renderDispatchDone = (title: string | undefined, result: string): string => {
  const head = title === undefined || title.trim().length === 0 ? "✅ Task finished" : `✅ ${title.trim()}`
  const body = result.trim()
  return body.length === 0 ? head : `${head}\n${body}`
}

export const bypassBindRefusal = (input: {
  readonly trust: Messenger.Trust
  readonly permissionMode: string
  readonly force: boolean
}): string | undefined => {
  if (input.trust === "operator" || input.force) return undefined
  if (input.permissionMode !== "bypass" && input.permissionMode !== "yolo") return undefined
  return (
    `This session is in "${input.permissionMode}" permission mode — it auto-approves every tool call. ` +
    `Binding an untrusted ${input.trust} chat to it means a stranger's messages drive an agent with no consent gate. ` +
    `Confirm with the user that this is intended (ideally switch to a curated agent preset first), then retry with force:true.`
  )
}

export const HELP_TEXT = [
  "NovaClaw remote control:",
  "/sessions — list your chats",
  "/use <n> — drive session n from here",
  "/status — this chat's link",
  "/pair <code> — pair this chat (code from Officer Settings → Messengers)",
  "/help — this message",
].join("\n")

export const floodChat = (chat: { readonly chatID: string; readonly parentID?: string | undefined }): string =>
  chat.parentID ?? chat.chatID
