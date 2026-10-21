export * as MessengerDriver from "./driver"

import type { Effect, Scope, Stream } from "effect"
import { Schema } from "effect"
import type { Messenger } from "@novaclaw/schema/messenger"


export class ConnectError extends Schema.TaggedErrorClass<ConnectError>()("MessengerDriver.ConnectError", {
  reason: Schema.String,
}) {}

export class ChallengeError extends Schema.TaggedErrorClass<ChallengeError>()("MessengerDriver.ChallengeError", {
  message: Schema.String,
}) {}

export class SendError extends Schema.TaggedErrorClass<SendError>()("MessengerDriver.SendError", {
  reason: Schema.String,
  retryable: Schema.Boolean,
}) {}

export class FileError extends Schema.TaggedErrorClass<FileError>()("MessengerDriver.FileError", {
  reason: Schema.String,
}) {}

export class ModerationError extends Schema.TaggedErrorClass<ModerationError>()("MessengerDriver.ModerationError", {
  reason: Schema.String,
}) {}

export const withAbortSignal = <A>(
  signal: AbortSignal,
  run: () => Promise<A>,
  onAbort?: () => unknown,
): Promise<A> =>
  new Promise<A>((resolve, reject) => {
    let settled = false
    const cleanup = () => signal.removeEventListener("abort", abort)
    const resolveOnce = (value: A) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(value)
    }
    const rejectOnce = (error: unknown) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const abort = () => {
      try {
        void onAbort?.()
      } catch {
        // Closing a provider client is best effort; the timeout still owns the outcome.
      }
      rejectOnce(signal.reason ?? new Error("messenger send aborted"))
    }
    if (signal.aborted) {
      abort()
      return
    }
    signal.addEventListener("abort", abort, { once: true })
    run().then(
      resolveOnce,
      rejectOnce,
    )
  })

export class LoginCodeError extends Schema.TaggedErrorClass<LoginCodeError>()("MessengerDriver.LoginCodeError", {
  reason: Schema.String,
  retryable: Schema.Boolean,
}) {}

export interface FileRef {
  readonly id: string
  readonly name?: string
  readonly mime?: string
  readonly size?: number
}

export interface Sender {
  readonly id: string
  readonly name: string
  readonly isSelf: boolean
  readonly owner?: boolean
}

export interface ChatSnapshot {
  readonly chatID: string
  readonly kind: Messenger.ChatKind
  readonly title: string
  readonly self?: boolean
  readonly parentID?: string
  readonly proposedAccess?: Messenger.SourceAccess
}

export interface HistoryEntry {
  readonly messageID: string
  readonly senderID: string
  readonly senderName: string
  readonly outgoing: boolean
  readonly text?: string
  readonly at: number
}

export type InboundEvent =
  | {
      readonly kind: "message"
      readonly chat: ChatSnapshot
      readonly messageID: string
      readonly sender: Sender
      readonly text?: string
      readonly attachments?: readonly FileRef[]
      readonly replyTo?: string
      readonly at: number
    }
  | {
      readonly kind: "edited"
      readonly chat: ChatSnapshot
      readonly messageID: string
      readonly text?: string
      readonly at: number
    }
  | { readonly kind: "deleted"; readonly chat: ChatSnapshot; readonly messageID: string; readonly at: number }
  | {
      readonly kind: "member"
      readonly chat: ChatSnapshot
      readonly change: "joined" | "left"
      readonly member: Sender
      readonly at: number
    }

export interface OutboundFile {
  readonly name: string
  readonly mime: string
  readonly data: Uint8Array
}

export interface OutboundMessage {
  readonly text?: string
  readonly file?: OutboundFile
  readonly replyTo?: string
}

export type ModerationAct =
  | { readonly act: "delete"; readonly messageID: string }
  /** Two INDEPENDENT modifiers, because platforms split the concept: `purgeSeconds` also deletes
   *  the member's recent messages (Discord `delete_message_seconds` — the spam-wave action, or a
   *  banned spammer's posts stay up for a human to clear by hand), while `durationDays` makes the
   *  ban temporary (Reddit). A driver that cannot honour one REFUSES rather than silently doing
   *  something else: a "7-day ban" quietly applied forever is worse than the caller asked for. */
  | { readonly act: "ban"; readonly userID: string; readonly purgeSeconds?: number; readonly durationDays?: number }
  | { readonly act: "kick"; readonly userID: string }
  | { readonly act: "mute"; readonly userID: string; readonly seconds?: number }
  | { readonly act: "pin"; readonly messageID: string }
  /** Put a removed/reported item back in the listings — the other half of queue moderation, where
   *  the decision is keep-or-remove rather than delete-or-ignore (Reddit's modqueue). */
  | { readonly act: "approve"; readonly messageID: string }
  /** Close the CHAT the op names to new replies (a resolved support thread, a heated post). Targets
   *  the conversation, not a message — `moderate(chatID, …)` already carries the target. */
  | { readonly act: "lock" }

export interface Connection {
  readonly inbound: Stream.Stream<InboundEvent, ConnectError>
  readonly send: (
    chatID: string,
    message: OutboundMessage,
  ) => Effect.Effect<{ messageID: string }, SendError | ChallengeError>
  readonly listChats?: () => Effect.Effect<readonly ChatSnapshot[], ConnectError | ChallengeError>
  readonly history?: (
    chatID: string,
    limit: number,
  ) => Effect.Effect<readonly HistoryEntry[], ConnectError | ChallengeError>
  readonly downloadFile?: (ref: FileRef) => Effect.Effect<Uint8Array, FileError>
  readonly moderate?: (chatID: string, act: ModerationAct) => Effect.Effect<void, ModerationError>
}

export interface ConnectContext {
  readonly account: Messenger.AccountInfo
  readonly secret: string | undefined
  readonly cursor: {
    readonly get: () => Effect.Effect<unknown>
    readonly set: (value: unknown) => Effect.Effect<void>
  }
}

export interface LoginProgress {
  readonly instructions: string
  readonly qrImage?: string
}

export interface LoginPending extends LoginProgress {
  readonly progress?: () => Effect.Effect<LoginProgress>
  readonly complete: (code: string) => Effect.Effect<{ session: string }, LoginCodeError | ChallengeError>
}

export interface LoginSupport {
  readonly begin: (ctx: {
    readonly account: Messenger.AccountInfo
    readonly inputs: Record<string, string>
  }) => Effect.Effect<LoginPending, ConnectError | ChallengeError, Scope.Scope>
}

export interface Driver {
  readonly id: string
  readonly meta: Messenger.DriverMeta
  readonly capabilities: (account: Messenger.AccountInfo) => Messenger.Capabilities
  readonly connect: (ctx: ConnectContext) => Effect.Effect<Connection, ConnectError | ChallengeError, Scope.Scope>
  readonly login?: LoginSupport
}
