export * as TelegramUserDriver from "./telegram-user"

import { Effect, Queue, Stream } from "effect"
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
  listChats: "full", // a user sees all their chats (unlike a bot)
  files: { up: true, down: true, maxBytes: 2_000_000_000 },
  edits: true,
  threads: false,
  moderation: { delete: false, ban: false, kick: false, mute: false, pin: false },
  format: "plain",
  maxChars: 4096,
}

export type UserClientFailure =
  | { readonly kind: "password-needed" }
  | { readonly kind: "bad-code"; readonly message: string }
  | { readonly kind: "challenge"; readonly message: string }
  | { readonly kind: "flood"; readonly seconds: number }
  | { readonly kind: "error"; readonly message: string }

export class UserClientError extends Error {
  constructor(readonly failure: UserClientFailure) {
    super(
      failure.kind === "password-needed"
        ? "two-step verification password needed"
        : failure.kind === "flood"
          ? `flood wait ${failure.seconds}s`
          : failure.message,
    )
    this.name = "UserClientError"
  }
}

export interface UserMessage {
  readonly chatID: string
  readonly chatKind: Messenger.ChatKind
  readonly chatAccess?: Messenger.SourceAccess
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

export interface UserClient {
  readonly me: () => Promise<{ readonly id: string; readonly name: string }>
  readonly sendCode: (phone: string) => Promise<{ readonly phoneCodeHash: string; readonly via: string }>
  readonly signIn: (input: {
    readonly phone: string
    readonly phoneCodeHash: string
    readonly code: string
  }) => Promise<void>
  readonly checkPassword: (password: string) => Promise<void>
  readonly exportSession: () => Promise<string>
  readonly pull: () => Promise<readonly UserMessage[]>
  readonly dialogs: (limit: number) => Promise<readonly ChatSnapshot[]>
  readonly history: (chatID: string, limit: number) => Promise<readonly UserMessage[]>
  readonly sendText: (chatID: string, text: string) => Promise<{ readonly messageID: string }>
  readonly sendFile: (chatID: string, file: OutboundFile, caption?: string) => Promise<{ readonly messageID: string }>
  readonly downloadFile: (fileID: string) => Promise<Uint8Array>
  readonly close: () => Promise<void>
}

export interface UserClientConfig {
  readonly apiId: number
  readonly apiHash: string
  readonly session?: string
}

export type UserClientFactory = (config: UserClientConfig) => Promise<UserClient>

const codeChannel = (via: string): string =>
  via === "app"
    ? "to your other Telegram apps"
    : via === "sms" || via === "sms_word" || via === "sms_phrase"
      ? "by SMS"
      : via === "call"
        ? "by phone call"
        : `via ${via}`

const failureText = (failure: UserClientFailure): string =>
  failure.kind === "flood"
    ? `Telegram asks to wait ${failure.seconds} seconds before trying again.`
    : failure.kind === "password-needed"
      ? "This account has two-step verification — restart the login and fill in the password field."
      : failure.message

const mapClientError = (error: unknown): ConnectError | ChallengeError => {
  if (error instanceof UserClientError && error.failure.kind === "challenge")
    return new ChallengeError({ message: error.failure.message })
  return new ConnectError({ reason: error instanceof UserClientError ? failureText(error.failure) : String(error) })
}

const tryClient = <A>(run: () => Promise<A>): Effect.Effect<A, ConnectError | ChallengeError> =>
  Effect.tryPromise({ try: run, catch: mapClientError })

const parseAccountConfig = (
  account: Messenger.AccountInfo,
): Effect.Effect<{ apiId: number; apiHash: string }, ConnectError> => {
  const apiId = Number(account.settings["apiId"] ?? "")
  const apiHash = (account.settings["apiHash"] ?? "").trim()
  if (!Number.isInteger(apiId) || apiId <= 0 || apiHash.length === 0)
    return Effect.fail(
      new ConnectError({
        reason:
          "This account is missing its Telegram API ID / hash — get them at my.telegram.org (API development tools) and fill both fields in Officer Settings → Messengers.",
      }),
    )
  return Effect.succeed({ apiId, apiHash })
}

const sentTracker = LinkedAccount.sentTracker

export const isSelfMessage: (
  message: Pick<UserMessage, "outgoing" | "chatID" | "messageID">,
  selfID: string,
  wasSentByUs: boolean,
) => boolean = LinkedAccount.isSelfMessage

export const make = (factory: UserClientFactory): Driver => {
  const acquire = (config: UserClientConfig) =>
    Effect.acquireRelease(
      tryClient(() => factory(config)),
      (client) => Effect.promise(() => client.close().catch(() => undefined)),
    )

  const login: LoginSupport = {
    begin: ({ account, inputs }) =>
      Effect.gen(function* () {
        const config = yield* parseAccountConfig(account)
        const phone = (inputs["phone"] ?? "").trim()
        if (phone.length === 0)
          return yield* Effect.fail(
            new ConnectError({ reason: "A phone number is required (international format, e.g. +49…)." }),
          )
        const password = (inputs["password"] ?? "").trim()
        const client = yield* acquire(config)
        const sent = yield* tryClient(() => client.sendCode(phone))
        const complete: LoginPending["complete"] = (code) =>
          Effect.gen(function* () {
            const trimmed = code.trim()
            if (trimmed.length === 0)
              return yield* Effect.fail(
                new LoginCodeError({ reason: "Enter the code Telegram sent you.", retryable: true }),
              )
            yield* Effect.tryPromise({
              try: () => client.signIn({ phone, phoneCodeHash: sent.phoneCodeHash, code: trimmed }),
              catch: (error) => error,
            }).pipe(
              Effect.catch((error) => {
                if (error instanceof UserClientError) {
                  if (error.failure.kind === "password-needed") {
                    if (password.length > 0)
                      return Effect.tryPromise({
                        try: () => client.checkPassword(password),
                        catch: (inner) => inner,
                      }).pipe(
                        Effect.catch((inner) =>
                          Effect.fail(
                            inner instanceof UserClientError && inner.failure.kind === "challenge"
                              ? new ChallengeError({ message: inner.failure.message })
                              : new LoginCodeError({
                                  reason:
                                    inner instanceof UserClientError && inner.failure.kind === "error"
                                      ? `Two-step verification failed: ${inner.failure.message}`
                                      : inner instanceof UserClientError
                                        ? failureText(inner.failure)
                                        : String(inner),
                                  retryable: false,
                                }),
                          ),
                        ),
                      )
                    return Effect.fail(new LoginCodeError({ reason: failureText(error.failure), retryable: false }))
                  }
                  if (error.failure.kind === "bad-code")
                    return Effect.fail(new LoginCodeError({ reason: error.failure.message, retryable: true }))
                  if (error.failure.kind === "challenge")
                    return Effect.fail(new ChallengeError({ message: error.failure.message }))
                  return Effect.fail(new LoginCodeError({ reason: failureText(error.failure), retryable: false }))
                }
                return Effect.fail(new LoginCodeError({ reason: String(error), retryable: false }))
              }),
            )
            const session = yield* Effect.tryPromise({
              try: () => client.exportSession(),
              catch: (error) => new LoginCodeError({ reason: String(error), retryable: false }),
            })
            return { session }
          })
        return {
          instructions: `Telegram sent a login code ${codeChannel(sent.via)} — enter it to finish signing in.`,
          complete,
        } satisfies LoginPending
      }),
  }

  return {
    id: "telegram-user",
    meta: {
      id: "telegram-user",
      name: "Telegram (your account)",
      icon: "speech-bubble",
      auth: "login",
      settings: [
        {
          type: "text",
          key: "apiId",
          message: "Telegram API ID — a number from my.telegram.org → API development tools (one-time setup)",
          placeholder: "1234567",
        },
        {
          type: "text",
          key: "apiHash",
          message: "Telegram API hash — from the same my.telegram.org page",
          placeholder: "32-character hash",
        },
      ],
      loginPrompts: [
        {
          type: "text",
          key: "phone",
          message: "Your phone number, international format",
          placeholder: "+491701234567",
        },
        {
          type: "text",
          key: "password",
          message: "Two-step verification password — only if your account has one",
          placeholder: "leave empty if none",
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
              reason: "This account isn't logged in yet — finish the Telegram login in Officer Settings → Messengers.",
            }),
          )
        const config = yield* parseAccountConfig(ctx.account)
        const client = yield* acquire({ ...config, session })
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
                  ...(message.chatAccess === undefined ? {} : { proposedAccess: message.chatAccess }),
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
                error._tag === "MessengerDriver.ChallengeError" ? new ConnectError({ reason: error.message }) : error,
              ),
            ),
            Effect.catchCause(() => Queue.shutdown(queue)),
          ),
        )

        const mapSendError = (error: unknown) => {
          if (error instanceof UserClientError && error.failure.kind === "challenge")
            return new ChallengeError({ message: failureText(error.failure) })
          if (error instanceof UserClientError)
            return new SendError({ reason: failureText(error.failure), retryable: error.failure.kind === "flood" })
          return new SendError({ reason: String(error), retryable: true })
        }

        const send = (chatID: string, message: { text?: string; file?: OutboundFile; replyTo?: string }) =>
          Effect.gen(function* () {
            let lastID = "0"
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
            lastID = result.messageID
            return { messageID: lastID }
          })

        return {
          inbound: Stream.fromQueue(queue),
          send,
          downloadFile: (ref) =>
            Effect.tryPromise({
              try: () => client.downloadFile(ref.id),
              catch: (error) =>
                new FileError({
                  reason: error instanceof UserClientError ? failureText(error.failure) : String(error),
                }),
            }),
          listChats: () =>
            tryClient(() =>
              client
                .dialogs(100)
                .then((chats) =>
                  chats.map((chat) =>
                    chat.chatID === me.id ? { ...chat, self: true, title: "Saved Messages" } : chat,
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
