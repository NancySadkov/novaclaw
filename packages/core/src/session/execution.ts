export * as SessionExecution from "./execution"

import { Context, Effect, Layer } from "effect"
import { LayerNode } from "../effect/layer-node"
import { Node } from "../effect/app-node"
import { SessionRunner } from "./runner/index"
import { SessionSchema } from "./schema"

export interface Interface {
  readonly active: Effect.Effect<ReadonlySet<SessionSchema.ID>>
  readonly resume: (sessionID: SessionSchema.ID) => Effect.Effect<void, SessionRunner.RunError>
  readonly adopt: (sessionID: SessionSchema.ID) => Effect.Effect<void>
  readonly wake: (sessionID: SessionSchema.ID) => Effect.Effect<void>
  readonly interrupt: (sessionID: SessionSchema.ID) => Effect.Effect<void>
  readonly stopping: (sessionID: SessionSchema.ID) => Effect.Effect<boolean>
  readonly stopCommand: (sessionID: SessionSchema.ID, commandID: string, reason: string) => Effect.Effect<boolean>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/SessionExecution") {}

export const node = LayerNode.unbound(Service, Node.tags.values.global)

export const noopLayer = Layer.succeed(
  Service,
  Service.of({
    active: Effect.succeed(new Set()),
    resume: () => Effect.void,
    adopt: () => Effect.void,
    wake: () => Effect.void,
    interrupt: () => Effect.void,
    stopping: () => Effect.succeed(false),
    stopCommand: () => Effect.succeed(false),
  }),
)
