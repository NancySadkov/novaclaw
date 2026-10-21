export * as MessengerDrivers from "./drivers"

import { Context, Effect, Layer } from "effect"
import { makeGlobalNode } from "../effect/app-node"
import type { Driver } from "./driver"
import { ExternalDriverSource } from "./external-driver-source"
import { DiscordDriver } from "./driver/discord"
import { EmailDriver } from "./driver/email"
import { EmailGmailDriver } from "./driver/email-gmail"
import { EmailImapSmtp } from "./driver/email-imap-smtp"
import { EmailOAuth } from "./driver/email-oauth"
import { EmailOAuthGoogle } from "./driver/email-oauth-google"
import { IrcDriver } from "./driver/irc"
import { OAuthLoopback } from "./oauth-loopback"
import { RedditDriver } from "./driver/reddit"
import { TelegramDriver } from "./driver/telegram"
import { TelegramUserDriver } from "./driver/telegram-user"
import { TelegramUserMtcute } from "./driver/telegram-user-mtcute"


const builtin: readonly Driver[] = [
  TelegramUserDriver.make(TelegramUserMtcute.factory),
  EmailDriver.make(EmailImapSmtp.factory, EmailOAuth.factory),
  EmailGmailDriver.make(
    EmailImapSmtp.factory,
    EmailOAuthGoogle.factory,
    OAuthLoopback.startLoopback,
    OAuthLoopback.openBrowser,
  ),
  TelegramDriver.driver,
  DiscordDriver.driver,
  IrcDriver.driver,
  RedditDriver.make((url, init) => fetch(url, init), OAuthLoopback.startLoopback, OAuthLoopback.openBrowser),
]

export interface Interface {
  readonly all: () => readonly Driver[]
  readonly get: (id: string) => Driver | undefined
}

export const make = (drivers: readonly Driver[]): Interface => ({
  all: () => drivers,
  get: (id) => drivers.find((driver) => driver.id === id),
})

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/MessengerDrivers") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const external = yield* ExternalDriverSource.Service
    const contributed = yield* external.drivers()
    return make([...builtin, ...contributed])
  }),
)

export const node = makeGlobalNode({ service: Service, layer, deps: [ExternalDriverSource.node] })
