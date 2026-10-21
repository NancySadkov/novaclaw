export * as EmailGmailDriver from "./email-gmail"

import { Deferred, Effect } from "effect"
import type { Messenger } from "@novaclaw/schema/messenger"
import type { Driver, LoginPending, LoginSupport } from "../driver"
import { ChallengeError, ConnectError, LoginCodeError } from "../driver"
import type { EmailAccountConfig, EmailClientFactory, EmailDefaults, StoredCredential } from "./email"
import { CAPS, makeConnect, parseEmailConfig, resolveEmailAuth } from "./email"
import type { AuthCodeFactory } from "./email-oauth-google"
import { codeChallengeS256, generateCodeVerifier, generateState } from "./email-oauth-google"
import type { LoopbackFactory } from "../oauth-loopback"


const GMAIL_DEFAULTS: EmailDefaults = {
  imapHost: "imap.gmail.com",
  imapPort: 993,
  smtpHost: "smtp.gmail.com",
  smtpPort: 587,
  tenant: "", // unused for Google (Microsoft-only)
}

const GMAIL_SCOPES = ["https://mail.google.com/"] as const

const GMAIL_DEFAULT_CLIENT_ID = ""
const GMAIL_DEFAULT_CLIENT_SECRET = ""

const effectiveClient = (
  config: EmailAccountConfig,
): { readonly clientId: string; readonly clientSecret?: string } | undefined => {
  const clientId = config.clientId ?? (GMAIL_DEFAULT_CLIENT_ID.length > 0 ? GMAIL_DEFAULT_CLIENT_ID : undefined)
  if (clientId === undefined) return undefined
  const clientSecret =
    config.clientSecret ?? (GMAIL_DEFAULT_CLIENT_SECRET.length > 0 ? GMAIL_DEFAULT_CLIENT_SECRET : undefined)
  return clientSecret === undefined ? { clientId } : { clientId, clientSecret }
}

export const make = (
  mailFactory: EmailClientFactory,
  authCodeFactory: AuthCodeFactory,
  loopbackFactory: LoopbackFactory,
  openBrowser: (url: string) => Effect.Effect<void>,
  options?: { readonly pollIntervalMs?: number },
): Driver => {
  const pollIntervalMs = options?.pollIntervalMs ?? 15_000

  const login: LoginSupport = {
    begin: ({ account }) =>
      Effect.gen(function* () {
        const config = yield* parseEmailConfig(account, GMAIL_DEFAULTS)
        const clientSpec = effectiveClient(config)
        if (clientSpec === undefined)
          return yield* Effect.fail(
            new ConnectError({
              reason:
                "Gmail sign-in needs a Google OAuth client. Paste a Google Cloud 'Desktop app' client ID (and secret) in Settings, or use an app password instead (paste it as the secret).",
            }),
          )
        const client = authCodeFactory({
          clientId: clientSpec.clientId,
          clientSecret: clientSpec.clientSecret,
          scopes: GMAIL_SCOPES,
        })

        const state = generateState()
        const verifier = generateCodeVerifier()
        const loopback = yield* loopbackFactory({ expectedState: state, provider: "Gmail" })
        const url = client.buildAuthorizeUrl({
          state,
          codeChallenge: codeChallengeS256(verifier),
          redirectUri: loopback.redirectUri,
          loginHint: config.email,
        })
        yield* openBrowser(url)

        const result = yield* Deferred.make<StoredCredential, LoginCodeError | ChallengeError>()
        yield* Effect.forkScoped(
          Effect.tryPromise({
            try: () => loopback.waitForCode,
            catch: (error) =>
              new LoginCodeError({ reason: `Google sign-in didn't complete: ${String(error)}`, retryable: false }),
          }).pipe(
            Effect.flatMap((code) =>
              Effect.tryPromise({
                try: () => client.exchangeCode({ code, codeVerifier: verifier, redirectUri: loopback.redirectUri }),
                catch: (error) =>
                  new ChallengeError({
                    message: `Google rejected the sign-in for ${config.email} (${String(error)}).`,
                  }),
              }),
            ),
            Effect.map(
              (token) => ({ refreshToken: token.refreshToken, email: config.email }) satisfies StoredCredential,
            ),
            Effect.matchCauseEffect({
              onFailure: (cause) => Deferred.failCause(result, cause),
              onSuccess: (stored) => Deferred.succeed(result, stored),
            }),
          ),
        )

        const complete: LoginPending["complete"] = () =>
          Effect.gen(function* () {
            if (!(yield* Deferred.isDone(result)))
              return yield* Effect.fail(
                new LoginCodeError({
                  reason: "Still waiting for you to finish the Google sign-in in your browser…",
                  retryable: true,
                }),
              )
            const stored = yield* Deferred.await(result)
            return { session: JSON.stringify(stored) }
          })

        return {
          instructions: `A browser window is opening for Google sign-in — approve access for ${config.email}. If it didn't open, copy this link into your browser:\n${url}`,
          complete,
        } satisfies LoginPending
      }),
  }

  const connect = makeConnect(
    mailFactory,
    pollIntervalMs,
    (account) => parseEmailConfig(account, GMAIL_DEFAULTS),
    (config, secret) =>
      resolveEmailAuth(
        config,
        secret,
        (c) => {
          const clientSpec = effectiveClient(c)
          return clientSpec === undefined
            ? undefined
            : authCodeFactory({
                clientId: clientSpec.clientId,
                clientSecret: clientSpec.clientSecret,
                scopes: GMAIL_SCOPES,
              }).refresh
        },
        "Google",
      ),
  )

  return {
    id: "email-gmail",
    meta: {
      id: "email-gmail",
      name: "Gmail",
      icon: "speech-bubble",
      auth: "login",
      loginStyle: "browser",
      settings: [
        { type: "text", key: "email", message: "Your Gmail address", placeholder: "you@gmail.com" },
        {
          type: "text",
          key: "clientId",
          message: "Google OAuth client ID",
          placeholder: "…apps.googleusercontent.com",
        },
        {
          type: "text",
          key: "clientSecret",
          message: "Google OAuth client secret",
          placeholder: "from your Google Cloud Desktop-app client",
        },
      ],
      loginPrompts: [],
      capabilities: CAPS,
    },
    capabilities: () => CAPS,
    login,
    connect,
  }
}
