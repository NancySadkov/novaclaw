export * as EmailOAuthGoogle from "./email-oauth-google"

import { createHash, randomBytes } from "node:crypto"
import type { TokenSet } from "./email"


const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth"
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token"

const base64url = (bytes: Buffer): string =>
  bytes.toString("base64").replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")

export const generateCodeVerifier = (): string => base64url(randomBytes(32))

export const codeChallengeS256 = (verifier: string): string => base64url(createHash("sha256").update(verifier).digest())

export const generateState = (): string => base64url(randomBytes(16))

export const form = (fields: Record<string, string>): string =>
  Object.entries(fields)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&")


export const parseGoogleToken = (body: unknown, nowMs: number): TokenSet => {
  const value = (body ?? {}) as Record<string, unknown>
  const accessToken = value["access_token"]
  if (typeof accessToken !== "string") {
    const description =
      typeof value["error_description"] === "string"
        ? value["error_description"]
        : typeof value["error"] === "string"
          ? value["error"]
          : "Google sign-in did not return an access token"
    throw new Error(String(description))
  }
  const refreshToken = value["refresh_token"]
  if (typeof refreshToken !== "string" || refreshToken.length === 0)
    throw new Error(
      "Google did not return a refresh token — remove NovaClaw at myaccount.google.com → Third-party access, then sign in again so consent re-prompts.",
    )
  const expiresIn = typeof value["expires_in"] === "number" ? value["expires_in"] : 3600
  return { accessToken, refreshToken, expiresAt: nowMs + expiresIn * 1000 }
}

export const parseGoogleRefresh = (body: unknown, previousRefreshToken: string, nowMs: number): TokenSet => {
  const value = (body ?? {}) as Record<string, unknown>
  const accessToken = value["access_token"]
  if (typeof accessToken !== "string") {
    const description = typeof value["error_description"] === "string" ? value["error_description"] : "refresh failed"
    throw new Error(String(description))
  }
  const refreshToken = typeof value["refresh_token"] === "string" ? value["refresh_token"] : previousRefreshToken
  const expiresIn = typeof value["expires_in"] === "number" ? value["expires_in"] : 3600
  return { accessToken, refreshToken, expiresAt: nowMs + expiresIn * 1000 }
}

export const buildAuthorizeUrl = (params: {
  readonly clientId: string
  readonly scopes: readonly string[]
  readonly state: string
  readonly codeChallenge: string
  readonly redirectUri: string
  readonly loginHint?: string
}): string => {
  const query: Record<string, string> = {
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    response_type: "code",
    scope: params.scopes.join(" "),
    access_type: "offline",
    prompt: "consent",
    state: params.state,
    code_challenge: params.codeChallenge,
    code_challenge_method: "S256",
  }
  if (params.loginHint && params.loginHint.length > 0) query["login_hint"] = params.loginHint
  return `${AUTH_ENDPOINT}?${form(query)}`
}


export interface AuthCodeConfig {
  readonly clientId: string
  readonly clientSecret?: string
  readonly scopes: readonly string[]
}

export interface AuthCodeClient {
  readonly buildAuthorizeUrl: (params: {
    readonly state: string
    readonly codeChallenge: string
    readonly redirectUri: string
    readonly loginHint?: string
  }) => string
  readonly exchangeCode: (params: {
    readonly code: string
    readonly codeVerifier: string
    readonly redirectUri: string
  }) => Promise<TokenSet>
  readonly refresh: (refreshToken: string) => Promise<TokenSet>
}

export type AuthCodeFactory = (config: AuthCodeConfig) => AuthCodeClient


const postForm = async (fields: Record<string, string>): Promise<unknown> => {
  const response = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form(fields),
  })
  return await response.json().catch(() => ({}))
}

export const make = (config: AuthCodeConfig): AuthCodeClient => ({
  buildAuthorizeUrl: ({ state, codeChallenge, redirectUri, loginHint }) =>
    buildAuthorizeUrl({
      clientId: config.clientId,
      scopes: config.scopes,
      state,
      codeChallenge,
      redirectUri,
      loginHint,
    }),
  exchangeCode: async ({ code, codeVerifier, redirectUri }) =>
    parseGoogleToken(
      await postForm({
        grant_type: "authorization_code",
        client_id: config.clientId,
        ...(config.clientSecret ? { client_secret: config.clientSecret } : {}),
        code,
        code_verifier: codeVerifier,
        redirect_uri: redirectUri,
      }),
      Date.now(),
    ),
  refresh: async (refreshToken) =>
    parseGoogleRefresh(
      await postForm({
        grant_type: "refresh_token",
        client_id: config.clientId,
        ...(config.clientSecret ? { client_secret: config.clientSecret } : {}),
        refresh_token: refreshToken,
      }),
      refreshToken,
      Date.now(),
    ),
})

export const factory: AuthCodeFactory = (config) => make(config)
