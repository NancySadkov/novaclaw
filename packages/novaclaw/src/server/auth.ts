export * as ServerAuth from "./auth"

import { ConfigService } from "@/effect/config-service"
import { ServerAuth as Shared } from "@novaclaw/server/auth"
import { Flag } from "@novaclaw/core/flag/flag"
import { ServerLaunchCredential } from "@novaclaw/core/server-launch-credential"
import { Config as EffectConfig, Option } from "effect"

export { authorized, effective, headerFrom, headersFrom, required, resolve } from "@novaclaw/server/auth"
export type {
  Credentials,
  DecodedCredentials,
  Effective,
  EffectiveSource,
  EnvCredentials,
  Info,
} from "@novaclaw/server/auth"

export class Config extends ConfigService.Service<Config>()("@novaclaw/InstanceServerAuthConfig", {
  password: EffectConfig.succeed(null).pipe(
    EffectConfig.map(() => {
      const password = ServerLaunchCredential.get().password
      return password === undefined ? Option.none<string>() : Option.some(password)
    }),
  ),
  username: EffectConfig.succeed(null).pipe(EffectConfig.map(() => ServerLaunchCredential.get().username)),
}) {}

function flagCredentials(): Shared.EnvCredentials {
  return {
    password: Flag.NOVACLAW_SERVER_PASSWORD,
    username: Flag.NOVACLAW_SERVER_USERNAME,
  }
}

export function header(credentials?: Shared.Credentials) {
  return Shared.headerFrom(flagCredentials(), credentials)
}

export function headers(credentials?: Shared.Credentials) {
  return Shared.headersFrom(flagCredentials(), credentials)
}
