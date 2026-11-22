export * as Ticket from "./ticket"

import { Ticket } from "@novaclaw/schema/ticket"
import { Cache, Context, Duration, Effect, Layer } from "effect"
import { makeGlobalNode } from "./effect/app-node"


const DEFAULT_TTL = Duration.seconds(60)
const CAPACITY = 10_000

export const AccessToken = Ticket.AccessToken

export type Scope =
  | {
      readonly kind: "pty.connect"
      readonly ptyID: string
      readonly directory?: string
      readonly workspaceID?: string
    }
  | {
      readonly kind: "device.connect"
    }
  | {
      readonly kind: "fs.read"
      readonly path: string
      readonly directory?: string
      readonly workspaceID?: string
    }

const canonical = (scope: Scope): string =>
  JSON.stringify(
    Object.entries(scope)
      .filter(([, value]) => value !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
  )

export interface Interface {
  issue(scope: Scope): Effect.Effect<typeof AccessToken.Type>
  consume(scope: Scope, ticket: string): Effect.Effect<boolean>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/Ticket") {}

const noLookup = () => Effect.die("Ticket cache must be used via set/invalidateWhen, never get")

export const make = (ttl: Duration.Input = DEFAULT_TTL) =>
  Effect.gen(function* () {
    const cache = yield* Cache.make<string, string>({ capacity: CAPACITY, lookup: noLookup, timeToLive: ttl })
    const expiresIn = Math.max(1, Math.round(Duration.toSeconds(Duration.fromInputUnsafe(ttl))))
    return Service.of({
      issue: Effect.fn("Ticket.issue")(function* (scope) {
        const ticket = crypto.randomUUID()
        yield* Cache.set(cache, ticket, canonical(scope))
        return { ticket, expires_in: expiresIn }
      }),
      consume: Effect.fn("Ticket.consume")(function* (scope, ticket) {
        const wanted = canonical(scope)
        return yield* Cache.invalidateWhen(cache, ticket, (stored) => stored === wanted)
      }),
    })
  })

export const layer = Layer.effect(Service, make())

export const defaultLayer = layer
export const node = makeGlobalNode({ service: Service, layer: layer, deps: [] })
