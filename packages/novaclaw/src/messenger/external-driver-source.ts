export * as NovaclawExternalDriverSource from "./external-driver-source"

import { Effect, Layer } from "effect"
import { Log } from "@novaclaw/schema/log"
import type { Driver } from "@novaclaw/core/messenger/driver"
import { WhatsAppBaileysDriver } from "@novaclaw/core/messenger/driver/whatsapp-baileys"
import { ExternalDriverSource } from "@novaclaw/core/messenger/external-driver-source"


const whatsappEnabled = () => (process.env.NOVACLAW_ENABLE_WHATSAPP ?? "").trim().length > 0

export const layer = Layer.effect(
  ExternalDriverSource.Service,
  Effect.gen(function* () {
    const drivers: Driver[] = []
    if (whatsappEnabled()) {
      const module = yield* Effect.promise(() => import("./whatsapp-baileys-socket"))
      drivers.push(WhatsAppBaileysDriver.make(module.factory))
      yield* Log.event("messenger.driver.whatsapp.enabled", {})
    }
    return ExternalDriverSource.Service.of({ drivers: () => Effect.succeed(drivers) })
  }),
)
