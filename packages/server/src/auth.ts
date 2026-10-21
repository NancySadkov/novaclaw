export * as ServerAuth from "./auth"

import { ServerLaunchCredential } from "@novaclaw/core/server-launch-credential"
import { Config as EffectConfig, Context, Effect, Layer, Option, Redacted } from "effect"


export type Credentials = {
  password?: string
  username?: string
}

export type DecodedCredentials = {
  readonly username: string
  readonly password: Redacted.Redacted
}

export type Info = {
  readonly password: Option.Option<string>
  readonly username: string
}

export type EffectiveSource = "stored" | "launcher" | "open"

export type Effective = {
  readonly config: Info
  readonly source: EffectiveSource
}

export class Config extends Context.Service<Config, Info>()("@novaclaw/ServerAuthConfig") {
  static layer(input: Info) {
    return Layer.succeed(this, this.of(input))
  }

  static get defaultLayer() {
    return Layer.suspend(() =>
      Layer.succeed(
        this,
        this.of({
          password: ServerLaunchCredential.get().password === undefined ? Option.none() : Option.some(ServerLaunchCredential.get().password!),
          username: ServerLaunchCredential.get().username,
        }),
      ),
    )
  }
}

export function resolve(config: Info, stored?: string | null): Effective {
  if (stored) return { config: { ...config, password: Option.some(stored) }, source: "stored" }
  if (Option.isSome(config.password) && config.password.value !== "") return { config, source: "launcher" }
  return { config, source: "open" }
}

export function effective(config: Info, stored?: string | null): Info {
  return resolve(config, stored).config
}

export function required(config: Info) {
  return Option.isSome(config.password) && config.password.value !== ""
}

export function authorized(credentials: DecodedCredentials, config: Info) {
  return (
    Option.isSome(config.password) &&
    credentials.username === config.username &&
    Redacted.value(credentials.password) === config.password.value
  )
}

export type EnvCredentials = {
  readonly password: string | undefined
  readonly username: string | undefined
}

export function headerFrom(env: EnvCredentials, credentials?: Credentials) {
  const password = credentials?.password ?? env.password
  if (!password) return undefined

  const username = credentials?.username ?? env.username ?? "novaclaw"
  return `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`
}

export function headersFrom(env: EnvCredentials, credentials?: Credentials) {
  const authorization = headerFrom(env, credentials)
  if (!authorization) return undefined
  return { Authorization: authorization }
}

function processEnvCredentials(): EnvCredentials {
  return {
    password: process.env.NOVACLAW_SERVER_PASSWORD,
    username: process.env.NOVACLAW_SERVER_USERNAME,
  }
}

export function header(credentials?: Credentials) {
  return headerFrom(processEnvCredentials(), credentials)
}

export function headers(credentials?: Credentials) {
  return headersFrom(processEnvCredentials(), credentials)
}
