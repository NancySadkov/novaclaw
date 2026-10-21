export * as EmailOAuth from "./email-oauth"

import type { DeviceCodeStart, OAuthClient, OAuthConfig, OAuthFactory, PollResult, TokenSet } from "./email"


const endpoint = (tenant: string, path: string) => `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/${path}`

const form = (fields: Record<string, string>): string =>
  Object.entries(fields)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&")


export const parseDeviceCode = (body: unknown): DeviceCodeStart => {
  const value = (body ?? {}) as Record<string, unknown>
  const deviceCode = value["device_code"]
  const userCode = value["user_code"]
  const verificationUri = value["verification_uri"] ?? value["verification_url"]
  if (typeof deviceCode !== "string" || typeof userCode !== "string" || typeof verificationUri !== "string")
    throw new Error(
      typeof value["error"] === "string"
        ? String(value["error_description"] ?? value["error"])
        : "malformed device-code response",
    )
  const interval = typeof value["interval"] === "number" ? value["interval"] : 5
  const expiresIn = typeof value["expires_in"] === "number" ? value["expires_in"] : 900
  return { deviceCode, userCode, verificationUri, interval, expiresIn }
}

export const parseTokenResponse = (body: unknown, nowMs: number): PollResult => {
  const value = (body ?? {}) as Record<string, unknown>
  const accessToken = value["access_token"]
  const refreshToken = value["refresh_token"]
  if (typeof accessToken === "string" && typeof refreshToken === "string") {
    const expiresIn = typeof value["expires_in"] === "number" ? value["expires_in"] : 3600
    return { kind: "token", token: { accessToken, refreshToken, expiresAt: nowMs + expiresIn * 1000 } }
  }
  const error = typeof value["error"] === "string" ? value["error"] : "invalid_grant"
  const description = typeof value["error_description"] === "string" ? value["error_description"] : error
  if (error === "authorization_pending") return { kind: "pending" }
  if (error === "slow_down") return { kind: "slow-down" }
  if (error === "authorization_declined")
    return { kind: "error", message: "You declined the sign-in.", retryable: false }
  if (error === "expired_token")
    return { kind: "error", message: "The sign-in code expired — start again.", retryable: false }
  return { kind: "error", message: description, retryable: false }
}

export const parseRefreshResponse = (body: unknown, previousRefreshToken: string, nowMs: number): TokenSet => {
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


const postForm = async (url: string, fields: Record<string, string>): Promise<unknown> => {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form(fields),
  })
  return await response.json().catch(() => ({}))
}

export const make = (config: OAuthConfig): OAuthClient => {
  const scope = config.scopes.join(" ")
  return {
    startDeviceCode: async () =>
      parseDeviceCode(await postForm(endpoint(config.tenant, "devicecode"), { client_id: config.clientId, scope })),
    pollToken: async (deviceCode) =>
      parseTokenResponse(
        await postForm(endpoint(config.tenant, "token"), {
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          client_id: config.clientId,
          device_code: deviceCode,
        }),
        Date.now(),
      ),
    refresh: async (refreshToken) =>
      parseRefreshResponse(
        await postForm(endpoint(config.tenant, "token"), {
          grant_type: "refresh_token",
          client_id: config.clientId,
          refresh_token: refreshToken,
          scope,
        }),
        refreshToken,
        Date.now(),
      ),
  }
}

export const factory: OAuthFactory = (config) => make(config)
