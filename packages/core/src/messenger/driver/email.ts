export * as EmailDriver from "./email"

import { Effect, Queue, Stream } from "effect"
import type { Messenger } from "@novaclaw/schema/messenger"
import { MessengerWire } from "../wire"
import type {
  ChatSnapshot,
  Connection,
  ConnectContext,
  Driver,
  InboundEvent,
  LoginPending,
  LoginSupport,
} from "../driver"
import { ChallengeError, ConnectError, LoginCodeError, SendError, withAbortSignal } from "../driver"
import { makeBoundedInboundQueue } from "./inbound-queue"
import { makeBoundedMap } from "./bounded-map"


export const CAPS: Messenger.Capabilities = {
  listChats: "full", // we can list recent inbox threads on demand (fetchRecent), so an agent can read
  files: { up: false, down: false }, // MIME attachments are P9 residue (text threads first)
  edits: false,
  threads: true,
  moderation: { delete: false, ban: false, kick: false, mute: false, pin: false },
  format: "plain",
  maxChars: 25_000, // a generous single-email body; longer replies chunk into several emails
}


export interface RawEmail {
  readonly uid: number
  readonly messageID: string
  readonly fromAddress: string
  readonly fromName?: string
  readonly subject: string
  readonly inReplyTo?: string
  readonly references?: readonly string[]
  readonly at: number
  readonly text: string
}

export interface OutboundEmail {
  readonly to: string
  readonly subject: string
  readonly text: string
  readonly inReplyTo?: string
  readonly references?: readonly string[]
}

export interface EmailClient {
  readonly fetchSince: (
    sinceUid: number,
  ) => Promise<{ readonly uidValidity: number; readonly messages: readonly RawEmail[] }>
  readonly fetchRecent: (limit: number) => Promise<{ readonly messages: readonly RawEmail[] }>
  readonly send: (email: OutboundEmail) => Promise<{ readonly messageID: string }>
  readonly startUid: number
  readonly uidValidity: number
  readonly close: () => Promise<void>
}

export interface EmailAuth {
  readonly user: string
  readonly accessToken?: string
  readonly password?: string
}

export interface EmailTransportConfig {
  readonly imapHost: string
  readonly imapPort: number
  readonly smtpHost: string
  readonly smtpPort: number
  readonly auth: EmailAuth
  readonly secure?: boolean
}

export type EmailClientFactory = (config: EmailTransportConfig) => Promise<EmailClient>


export interface DeviceCodeStart {
  readonly userCode: string
  readonly verificationUri: string
  readonly deviceCode: string
  readonly interval: number
  readonly expiresIn: number
}

export interface TokenSet {
  readonly accessToken: string
  readonly refreshToken: string
  readonly expiresAt: number
}

export type PollResult =
  | { readonly kind: "token"; readonly token: TokenSet }
  | { readonly kind: "pending" }
  | { readonly kind: "slow-down" }
  | { readonly kind: "error"; readonly message: string; readonly retryable: boolean }

export interface OAuthClient {
  readonly startDeviceCode: () => Promise<DeviceCodeStart>
  readonly pollToken: (deviceCode: string) => Promise<PollResult>
  readonly refresh: (refreshToken: string) => Promise<TokenSet>
}

export interface OAuthConfig {
  readonly clientId: string
  readonly tenant: string
  readonly scopes: readonly string[]
  readonly email: string
}

export type OAuthFactory = (config: OAuthConfig) => OAuthClient


export const normalizeSubject = (subject: string): string => {
  let out = subject.trim()
  const prefix = /^(re|fwd|fw|aw|sv|antw|wg)(\[\d+\])?\s*:\s*/i
  while (prefix.test(out)) out = out.replace(prefix, "").trim()
  return out.length === 0 ? "(no subject)" : out
}

export const threadRoot = (email: Pick<RawEmail, "messageID" | "inReplyTo" | "references">): string => {
  const root = email.references?.find((ref) => ref.trim().length > 0)
  if (root !== undefined) return root.trim()
  if (email.inReplyTo !== undefined && email.inReplyTo.trim().length > 0) return email.inReplyTo.trim()
  return email.messageID
}

export interface ThreadState {
  readonly to: string
  readonly subject: string
  readonly lastMessageID: string
  readonly references: readonly string[]
}

export const threadStateFrom = (email: RawEmail): ThreadState => ({
  to: email.fromAddress,
  subject: email.subject,
  lastMessageID: email.messageID,
  references: [...(email.references ?? []), email.messageID].filter((ref) => ref.trim().length > 0),
})

export const buildReply = (state: ThreadState, text: string): OutboundEmail => {
  const base = normalizeSubject(state.subject)
  return {
    to: state.to,
    subject: `Re: ${base}`,
    text,
    inReplyTo: state.lastMessageID,
    references: state.references,
  }
}

export const toInbound = (email: RawEmail, selfAddress: string): InboundEvent => {
  const root = threadRoot(email)
  const chat: ChatSnapshot = {
    chatID: root,
    kind: "thread",
    title: normalizeSubject(email.subject),
    proposedAccess: "private",
  }
  const isSelf = email.fromAddress.trim().toLowerCase() === selfAddress.trim().toLowerCase()
  return {
    kind: "message",
    chat,
    messageID: email.messageID,
    sender: {
      id: email.fromAddress,
      name: email.fromName?.trim() || email.fromAddress,
      isSelf,
      ...(isSelf ? { owner: true } : {}),
    },
    text: email.text,
    ...(email.inReplyTo === undefined ? {} : { replyTo: email.inReplyTo }),
    at: email.at,
  }
}


export interface EmailAccountConfig {
  readonly email: string
  readonly imapHost: string
  readonly imapPort: number
  readonly smtpHost: string
  readonly smtpPort: number
  readonly clientId: string | undefined
  readonly clientSecret: string | undefined
  readonly tenant: string
}

export interface EmailDefaults {
  readonly imapHost: string
  readonly imapPort: number
  readonly smtpHost: string
  readonly smtpPort: number
  readonly tenant: string
}

const OUTLOOK_DEFAULTS: EmailDefaults = {
  imapHost: "outlook.office365.com",
  imapPort: 993,
  smtpHost: "smtp.office365.com",
  smtpPort: 587,
  tenant: "consumers",
}

const OUTLOOK_SCOPES = [
  "https://outlook.office.com/IMAP.AccessAsUser.All",
  "https://outlook.office.com/SMTP.Send",
  "offline_access",
] as const

export const parseEmailConfig = (
  account: Messenger.AccountInfo,
  defaults: EmailDefaults,
): Effect.Effect<EmailAccountConfig, ConnectError> =>
  Effect.gen(function* () {
    const email = (account.settings["email"] ?? "").trim()
    const clientId = (account.settings["clientId"] ?? "").trim()
    const clientSecret = (account.settings["clientSecret"] ?? "").trim()
    if (email.length === 0)
      return yield* Effect.fail(
        new ConnectError({
          reason: "This email account needs the mailbox address — fill it in Officer Settings → Messengers.",
        }),
      )
    const port = (key: string, fallback: number) => {
      const value = Number((account.settings[key] ?? "").trim())
      return Number.isInteger(value) && value > 0 && value <= 65535 ? value : fallback
    }
    return {
      email,
      clientId: clientId.length > 0 ? clientId : undefined,
      clientSecret: clientSecret.length > 0 ? clientSecret : undefined,
      imapHost: (account.settings["imapHost"] ?? "").trim() || defaults.imapHost,
      imapPort: port("imapPort", defaults.imapPort),
      smtpHost: (account.settings["smtpHost"] ?? "").trim() || defaults.smtpHost,
      smtpPort: port("smtpPort", defaults.smtpPort),
      tenant: (account.settings["tenant"] ?? "").trim() || defaults.tenant,
    }
  })

export interface StoredCredential {
  readonly refreshToken: string
  readonly email: string
}

export const parseStored = (secret: string): StoredCredential | undefined => {
  try {
    const value = JSON.parse(secret) as { refreshToken?: unknown; email?: unknown }
    if (typeof value.refreshToken === "string" && typeof value.email === "string")
      return { refreshToken: value.refreshToken, email: value.email }
  } catch {
    /* not our JSON shape */
  }
  return undefined
}

export const resolveEmailAuth = (
  config: EmailAccountConfig,
  secret: string,
  makeRefresh: (config: EmailAccountConfig) => ((refreshToken: string) => Promise<TokenSet>) | undefined,
  providerLabel: string,
): Effect.Effect<EmailAuth, ConnectError | ChallengeError> =>
  Effect.gen(function* () {
    const stored = parseStored(secret)
    if (stored === undefined) return { user: config.email, password: secret }
    const refresh = makeRefresh(config)
    if (refresh === undefined)
      return yield* Effect.fail(
        new ConnectError({
          reason: "This OAuth mailbox is missing its client ID — re-add it in Officer Settings → Messengers.",
        }),
      )
    const token = yield* Effect.tryPromise({
      try: () => refresh(stored.refreshToken),
      catch: (error) =>
        new ChallengeError({
          message: `${providerLabel} rejected the saved sign-in for ${config.email} (${String(error)}) — sign in again in Officer Settings → Messengers.`,
        }),
    })
    return { user: config.email, accessToken: token.accessToken } satisfies EmailAuth
  })


const POLL_INTERVAL_MS = 15_000

export const makeConnect =
  (
    mailFactory: EmailClientFactory,
    pollIntervalMs: number,
    resolveConfig: (account: Messenger.AccountInfo) => Effect.Effect<EmailAccountConfig, ConnectError>,
    resolveAuth: (
      config: EmailAccountConfig,
      secret: string,
    ) => Effect.Effect<EmailAuth, ConnectError | ChallengeError>,
  ) =>
  (ctx: ConnectContext) =>
    Effect.gen(function* () {
      const config = yield* resolveConfig(ctx.account)
      if (ctx.secret === undefined || ctx.secret.length === 0)
        return yield* Effect.fail(
          new ConnectError({
            reason: "This mailbox isn't signed in yet — sign in (or paste an app password) in Officer Settings → Messengers.",
          }),
        )

      const auth = yield* resolveAuth(config, ctx.secret)

      const client = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () =>
            mailFactory({
              imapHost: config.imapHost,
              imapPort: config.imapPort,
              smtpHost: config.smtpHost,
              smtpPort: config.smtpPort,
              auth,
            }),
          catch: (error) =>
            new ConnectError({ reason: `Could not reach the mail server for ${config.email}: ${String(error)}` }),
        }),
        (open) => Effect.promise(() => open.close().catch(() => undefined)),
      )

      const threads = makeBoundedMap<string, ThreadState>(4096)
      const queue = yield* makeBoundedInboundQueue<InboundEvent, ConnectError>()

      const readCursor = Effect.gen(function* () {
        const raw = yield* ctx.cursor.get().pipe(Effect.orElseSucceed(() => undefined))
        if (raw !== null && typeof raw === "object" && "uid" in raw && "uidValidity" in raw) {
          const value = raw as { uid: unknown; uidValidity: unknown }
          if (typeof value.uid === "number" && typeof value.uidValidity === "number")
            return value as { uid: number; uidValidity: number }
        }
        const fresh = { uid: client.startUid, uidValidity: client.uidValidity }
        yield* ctx.cursor.set(fresh).pipe(Effect.ignore)
        return fresh
      })

      const pump = Effect.gen(function* () {
        let cursor = yield* readCursor
        while (true) {
          const batch = yield* Effect.tryPromise({
            try: () => client.fetchSince(cursor.uidValidity === 0 ? 0 : cursor.uid),
            catch: (error) => new ConnectError({ reason: `Mail fetch failed for ${config.email}: ${String(error)}` }),
          })
          if (batch.uidValidity !== cursor.uidValidity && cursor.uidValidity !== 0) {
            cursor = { uid: 0, uidValidity: batch.uidValidity }
          }
          for (const email of batch.messages) {
            if (email.uid <= cursor.uid && cursor.uidValidity === batch.uidValidity) continue
            const event = toInbound(email, config.email)
            if (event.kind === "message" && event.sender.isSelf !== true)
              threads.set(event.chat.chatID, threadStateFrom(email))
            yield* Queue.offer(queue, event)
            cursor = { uid: Math.max(cursor.uid, email.uid), uidValidity: batch.uidValidity }
            yield* ctx.cursor.set(cursor).pipe(Effect.ignore)
          }
          yield* Effect.sleep(`${pollIntervalMs} millis`)
        }
      })
      yield* Effect.forkScoped(
        pump.pipe(
          Effect.catch((error) => Queue.fail(queue, error)),
          Effect.catchCause(() => Queue.shutdown(queue)),
        ),
      )

      let sentSeq = 0
      const send = (chatID: string, message: { text?: string }) =>
        Effect.gen(function* () {
          const text = message.text ?? ""
          if (text.length === 0) return { messageID: "0" }
          const state = threads.get(chatID)
          if (state === undefined)
            return yield* Effect.fail(
              new SendError({
                reason:
                  "No email thread to reply to here yet — email is reply-only (the driver answers a thread it has received). Wait for the client to write first.",
                retryable: false,
              }),
            )
          const last = yield* Effect.tryPromise({
            try: (signal) => withAbortSignal(signal, () => client.send(buildReply(state, text)), client.close),
            catch: (error) =>
              new SendError({ reason: `Could not send the email: ${String(error)}`, retryable: true }),
          })
          sentSeq += 1
          return { messageID: last.messageID || `email-out-${sentSeq}` }
        })

      const recent = (limit: number) =>
        Effect.tryPromise({
          try: () => client.fetchRecent(Math.max(1, Math.min(limit, 50))),
          catch: (error) =>
            new ConnectError({ reason: `Could not read recent mail for ${config.email}: ${String(error)}` }),
        }).pipe(
          Effect.tap((batch) =>
            Effect.sync(() => {
              for (const mail of batch.messages) {
                const event = toInbound(mail, config.email)
                if (event.kind === "message" && event.sender.isSelf !== true)
                  threads.set(event.chat.chatID, threadStateFrom(mail))
              }
            }),
          ),
        )

      const history = (_chatID: string, limit: number) =>
        recent(limit).pipe(
          Effect.map((batch) =>
            batch.messages.map((mail) => {
              const isSelf = mail.fromAddress.trim().toLowerCase() === config.email.trim().toLowerCase()
              return {
                messageID: mail.messageID,
                senderID: mail.fromAddress,
                senderName: mail.fromName?.trim() || mail.fromAddress,
                outgoing: isSelf,
                text: `${mail.subject ? `Subject: ${MessengerWire.flatten(mail.subject)}\n` : ""}${mail.text}`,
                at: mail.at,
              }
            }),
          ),
        )

      const listChats = () =>
        recent(20).pipe(
          Effect.map((batch) =>
            batch.messages.map((mail) => ({
              chatID: threadRoot(mail),
              kind: "thread" as const,
              title: normalizeSubject(mail.subject) + ` — ${mail.fromName?.trim() || mail.fromAddress}`,
            })),
          ),
        )

      return { inbound: Stream.fromQueue(queue), send, history, listChats } satisfies Connection
    })


export const make = (
  mailFactory: EmailClientFactory,
  oauthFactory: OAuthFactory,
  options?: { readonly pollIntervalMs?: number },
): Driver => {
  const pollIntervalMs = options?.pollIntervalMs ?? POLL_INTERVAL_MS
  const oauthFor = (config: EmailAccountConfig, clientId: string): OAuthClient =>
    oauthFactory({ clientId, tenant: config.tenant, scopes: OUTLOOK_SCOPES, email: config.email })

  const login: LoginSupport = {
    begin: ({ account }) =>
      Effect.gen(function* () {
        const config = yield* parseEmailConfig(account, OUTLOOK_DEFAULTS)
        if (config.clientId === undefined)
          return yield* Effect.fail(
            new ConnectError({
              reason:
                "OAuth sign-in needs a Microsoft client ID. Add it in Settings, or use an app-password account instead (paste the password as the secret — no OAuth).",
            }),
          )
        const oauth = oauthFor(config, config.clientId)
        const start = yield* Effect.tryPromise({
          try: () => oauth.startDeviceCode(),
          catch: (error) => new ConnectError({ reason: `Could not start Microsoft sign-in: ${String(error)}` }),
        })
        const complete: LoginPending["complete"] = () =>
          Effect.gen(function* () {
            const result = yield* Effect.tryPromise({
              try: () => oauth.pollToken(start.deviceCode),
              catch: (error) =>
                new LoginCodeError({ reason: `Sign-in check failed: ${String(error)}`, retryable: true }),
            })
            if (result.kind === "pending" || result.kind === "slow-down")
              return yield* Effect.fail(
                new LoginCodeError({
                  reason:
                    "Still waiting for you to approve the sign-in in your browser — finish that, then click Done again.",
                  retryable: true,
                }),
              )
            if (result.kind === "error")
              return yield* Effect.fail(
                result.retryable
                  ? new LoginCodeError({ reason: result.message, retryable: true })
                  : new ChallengeError({ message: result.message }),
              )
            const stored: StoredCredential = { refreshToken: result.token.refreshToken, email: config.email }
            return { session: JSON.stringify(stored) }
          })
        return {
          instructions: `Open ${start.verificationUri} in a browser and enter the code ${start.userCode} to sign ${config.email} in, then click Done.`,
          complete,
        } satisfies LoginPending
      }),
  }

  const connect = makeConnect(
    mailFactory,
    pollIntervalMs,
    (account) => parseEmailConfig(account, OUTLOOK_DEFAULTS),
    (config, secret) =>
      resolveEmailAuth(
        config,
        secret,
        (c) => (c.clientId === undefined ? undefined : oauthFor(c, c.clientId).refresh),
        "Microsoft",
      ),
  )

  return {
    id: "email",
    meta: {
      id: "email",
      name: "Email (your mailbox)",
      icon: "speech-bubble",
      auth: "login",
      settings: [
        { type: "text", key: "email", message: "Your mailbox address", placeholder: "you@outlook.com" },
        {
          type: "text",
          key: "clientId",
          message: "OAuth client ID (Microsoft requires OAuth for Outlook/365)",
          placeholder: "00000000-0000-0000-0000-000000000000",
        },
        {
          type: "text",
          key: "imapHost",
          message: "IMAP host (default: Outlook)",
          placeholder: OUTLOOK_DEFAULTS.imapHost,
        },
        { type: "text", key: "imapPort", message: "IMAP port", placeholder: String(OUTLOOK_DEFAULTS.imapPort) },
        {
          type: "text",
          key: "smtpHost",
          message: "SMTP host (default: Outlook)",
          placeholder: OUTLOOK_DEFAULTS.smtpHost,
        },
        { type: "text", key: "smtpPort", message: "SMTP port", placeholder: String(OUTLOOK_DEFAULTS.smtpPort) },
      ],
      loginPrompts: [],
      capabilities: CAPS,
    },
    capabilities: () => CAPS,
    login,
    connect,
  }
}
