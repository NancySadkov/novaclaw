export * as WhatsAppBaileysDriver from "./whatsapp-baileys"

import { Deferred, Effect, Queue, Stream } from "effect"
import { LinkedAccount } from "./linked-account"
import type { Messenger } from "@novaclaw/schema/messenger"
import type {
  ChatSnapshot,
  Connection,
  ConnectContext,
  Driver,
  FileRef,
  InboundEvent,
  LoginPending,
  LoginSupport,
  OutboundFile,
} from "../driver"
import { ChallengeError, ConnectError, FileError, LoginCodeError, SendError, withAbortSignal } from "../driver"
import { makeBoundedInboundQueue } from "./inbound-queue"


const CAPS: Messenger.Capabilities = {
  listChats: "full", // a linked device sees the account's chats (accumulated from the socket store)
  files: { up: true, down: true, maxBytes: 16_000_000 }, // WhatsApp's common media cap
  edits: false,
  threads: false,
  moderation: { delete: false, ban: false, kick: false, mute: false, pin: false }, // §2.1: no moderation
  format: "plain", // a human typing emits no markup, and plain can't inject entities
  maxChars: 4096, // long messages chunk (human-paced), even though WhatsApp permits more
}

export type WAClientFailure =
  | { readonly kind: "logged-out" }
  | { readonly kind: "challenge"; readonly message: string }
  | { readonly kind: "error"; readonly message: string }

export class WAClientError extends Error {
  constructor(readonly failure: WAClientFailure) {
    super(failure.kind === "logged-out" ? "WhatsApp session logged out" : failure.message)
    this.name = "WAClientError"
  }
}

export interface WAMessage {
  readonly chatID: string
  readonly chatKind: Messenger.ChatKind
  readonly chatTitle: string
  readonly messageID: string
  readonly senderID: string
  readonly senderName: string
  readonly outgoing: boolean
  readonly text?: string
  readonly attachments?: readonly FileRef[]
  readonly replyTo?: string
  readonly at: number
}

export interface WALink {
  readonly qr?: string
  readonly qrImage?: string
  readonly pairingCode?: string
}

export interface WAClient {
  readonly me: () => Promise<{ readonly id: string; readonly name: string }>
  readonly startLink: (phone?: string) => Promise<WALink>
  readonly currentLink: () => WALink
  readonly waitForOpen: () => Promise<void>
  readonly exportAuth: () => Promise<string>
  readonly pull: () => Promise<readonly WAMessage[]>
  readonly chats: (limit: number) => Promise<readonly ChatSnapshot[]>
  readonly history: (chatID: string, limit: number) => Promise<readonly WAMessage[]>
  readonly sendText: (chatID: string, text: string) => Promise<{ readonly messageID: string }>
  readonly sendFile: (chatID: string, file: OutboundFile, caption?: string) => Promise<{ readonly messageID: string }>
  readonly downloadFile: (fileID: string) => Promise<Uint8Array>
  readonly close: () => Promise<void>
}

export interface WAClientConfig {
  readonly session?: string
}

export type WAClientFactory = (config: WAClientConfig) => Promise<WAClient>

const failureText = (failure: WAClientFailure): string =>
  failure.kind === "logged-out"
    ? "WhatsApp unlinked this device — re-link it in Officer Settings → Messengers."
    : failure.message

const mapClientError = (error: unknown): ConnectError | ChallengeError => {
  if (error instanceof WAClientError && (error.failure.kind === "logged-out" || error.failure.kind === "challenge"))
    return new ChallengeError({ message: failureText(error.failure) })
  return new ConnectError({ reason: error instanceof WAClientError ? failureText(error.failure) : String(error) })
}

const tryClient = <A>(run: () => Promise<A>): Effect.Effect<A, ConnectError | ChallengeError> =>
  Effect.tryPromise({ try: run, catch: mapClientError })

const sentTracker = LinkedAccount.sentTracker

export const foldSelfAddress = (jid: string, self: { readonly id: string; readonly lid?: string }): string =>
  self.lid !== undefined && self.lid.length > 0 && jid === self.lid ? self.id : jid

export const isSelfMessage: (
  message: Pick<WAMessage, "outgoing" | "chatID" | "messageID">,
  selfID: string,
  wasSentByUs: boolean,
) => boolean = LinkedAccount.isSelfMessage

const SCAN_STEPS =
  "On your phone, open WhatsApp and go to:\n" +
  "1. Settings (iPhone) — or the ⋮ menu (Android)\n" +
  "2. Linked devices\n" +
  "3. Link a device\n" +
  "4. Point it at the code below.\n\n" +
  "⚠️ Not the QR button on the main chats screen — that one adds a contact and will never link " +
  "NovaClaw. It has to be Linked devices → Link a device."

export const linkInstructions = (link: WALink): string =>
  link.pairingCode !== undefined
    ? "On your phone, open WhatsApp → Settings (iPhone) or the ⋮ menu (Android) → Linked devices → " +
      `Link a device → Link with phone number instead, then enter this code: ${link.pairingCode}`
    : link.qrImage !== undefined
      ? `${SCAN_STEPS}\n\nThe code refreshes every few seconds — just scan whichever one is on screen.`
      : link.qr !== undefined
        ? `${SCAN_STEPS}\n\n${link.qr}`
        : "On your phone, open WhatsApp → Linked devices → Link a device to finish."

const linkProgress = (link: WALink) => ({
  instructions: linkInstructions(link),
  ...(link.qrImage !== undefined ? { qrImage: link.qrImage } : {}),
})

export const make = (factory: WAClientFactory): Driver => {
  const acquire = (config: WAClientConfig) =>
    Effect.acquireRelease(
      tryClient(() => factory(config)),
      (client) => Effect.promise(() => client.close().catch(() => undefined)),
    )

  const login: LoginSupport = {
    begin: ({ account, inputs }) =>
      Effect.gen(function* () {
        void account
        const phone = (inputs["phone"] ?? "").trim()
        const client = yield* acquire({})
        const link = yield* tryClient(() => client.startLink(phone.length > 0 ? phone : undefined))

        const result = yield* Deferred.make<string, LoginCodeError | ChallengeError>()
        yield* Effect.forkScoped(
          tryClient(() => client.waitForOpen()).pipe(
            Effect.flatMap(() =>
              Effect.tryPromise({
                try: () => client.exportAuth(),
                catch: (error) =>
                  new LoginCodeError({
                    reason: `Could not save the WhatsApp session: ${String(error)}`,
                    retryable: false,
                  }),
              }),
            ),
            Effect.mapError((error) =>
              error._tag === "MessengerDriver.ConnectError"
                ? new LoginCodeError({ reason: error.reason, retryable: false })
                : (error as ChallengeError | LoginCodeError),
            ),
            Effect.matchCauseEffect({
              onFailure: (cause) => Deferred.failCause(result, cause),
              onSuccess: (session) => Deferred.succeed(result, session),
            }),
          ),
        )

        const complete: LoginPending["complete"] = () =>
          Effect.gen(function* () {
            if (!(yield* Deferred.isDone(result)))
              return yield* Effect.fail(
                new LoginCodeError({
                  reason: "Still waiting for you to link this device in WhatsApp…",
                  retryable: true,
                }),
              )
            return { session: yield* Deferred.await(result) }
          })

        return {
          ...linkProgress(link),
          progress: () => Effect.sync(() => linkProgress(client.currentLink())),
          complete,
        } satisfies LoginPending
      }),
  }

  return {
    id: "whatsapp",
    meta: {
      id: "whatsapp",
      name: "WhatsApp",
      icon: "speech-bubble",
      auth: "login",
      loginStyle: "browser", // out-of-band QR/pairing link — nothing to type; the wizard waits + polls
      settings: [],
      loginPrompts: [
        {
          type: "text",
          key: "phone",
          message: "Your phone number (international format) — only for pairing-code linking; leave blank to scan a QR",
          placeholder: "+491701234567",
        },
      ],
      capabilities: CAPS,
    },
    capabilities: () => CAPS,
    login,
    connect: (ctx: ConnectContext) =>
      Effect.gen(function* () {
        const session = ctx.secret
        if (session === undefined || session.length === 0)
          return yield* Effect.fail(
            new ConnectError({
              reason: "This WhatsApp account isn't linked yet — finish linking in Officer Settings → Messengers.",
            }),
          )
        const client = yield* acquire({ session })
        const me = yield* tryClient(() => client.me())
        const sent = sentTracker(512)

        const queue = yield* makeBoundedInboundQueue<InboundEvent, ConnectError>()
        const pump = Effect.gen(function* () {
          while (true) {
            const batch = yield* tryClient(() => client.pull())
            for (const message of batch) {
              const sentByUs = sent.has(message.chatID, message.messageID)
              yield* Queue.offer(queue, {
                kind: "message",
                chat: {
                  chatID: message.chatID,
                  kind: message.chatKind,
                  title: message.chatTitle,
                  ...(message.chatID === me.id ? { self: true } : {}),
                  proposedAccess: "private",
                },
                messageID: message.messageID,
                sender: {
                  id: message.senderID,
                  name: message.senderName,
                  isSelf: isSelfMessage(message, me.id, sentByUs),
                  ...(message.outgoing && !sentByUs ? { owner: true } : {}),
                },
                ...(message.text !== undefined && message.text.length > 0 ? { text: message.text } : {}),
                ...(message.attachments !== undefined && message.attachments.length > 0
                  ? { attachments: message.attachments }
                  : {}),
                ...(message.replyTo !== undefined ? { replyTo: message.replyTo } : {}),
                at: message.at,
              })
            }
          }
        })
        yield* Effect.forkScoped(
          pump.pipe(
            Effect.catch((error) =>
              Queue.fail(
                queue,
                error._tag === "MessengerDriver.ChallengeError"
                  ? new ConnectError({ reason: error.message })
                  : error,
              ),
            ),
            Effect.catchCause(() => Queue.shutdown(queue)),
          ),
        )

        const mapSendError = (error: unknown) => {
          if (
            error instanceof WAClientError &&
            (error.failure.kind === "logged-out" || error.failure.kind === "challenge")
          )
            return new ChallengeError({ message: failureText(error.failure) })
          return new SendError({
            reason: error instanceof WAClientError ? failureText(error.failure) : String(error),
            retryable: true,
          })
        }

        const send = (chatID: string, message: { text?: string; file?: OutboundFile }) =>
          Effect.gen(function* () {
            if (message.file !== undefined) {
              const result = yield* Effect.tryPromise({
                try: (signal) =>
                  withAbortSignal(signal, () => client.sendFile(chatID, message.file!, message.text), client.close),
                catch: mapSendError,
              })
              sent.add(chatID, result.messageID)
              return { messageID: result.messageID }
            }
            if (message.text === undefined || message.text.length === 0) return { messageID: "0" }
            const result = yield* Effect.tryPromise({
              try: (signal) => withAbortSignal(signal, () => client.sendText(chatID, message.text!), client.close),
              catch: mapSendError,
            })
            sent.add(chatID, result.messageID)
            const lastID = result.messageID
            return { messageID: lastID }
          })

        return {
          inbound: Stream.fromQueue(queue),
          send,
          downloadFile: (ref) =>
            Effect.tryPromise({
              try: () => client.downloadFile(ref.id),
              catch: (error) =>
                new FileError({ reason: error instanceof WAClientError ? failureText(error.failure) : String(error) }),
            }),
          listChats: () =>
            tryClient(() =>
              client
                .chats(100)
                .then((chats) =>
                  chats.map((chat) =>
                    chat.chatID === me.id ? { ...chat, self: true, title: "Message Yourself" } : chat,
                  ),
                ),
            ),
          history: (chatID, limit) =>
            tryClient(() =>
              client.history(chatID, limit).then((messages) =>
                messages.map((message) => ({
                  messageID: message.messageID,
                  senderID: message.senderID,
                  senderName: message.senderName,
                  outgoing: message.outgoing,
                  ...(message.text !== undefined && message.text.length > 0 ? { text: message.text } : {}),
                  at: message.at,
                })),
              ),
            ),
        } satisfies Connection
      }),
  }
}
