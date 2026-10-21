export * as CommunityPost from "./post"

import { Context, Effect, Layer } from "effect"
import { CommunityChannels } from "./channels"
import { CommunityMessage } from "./message"
import { CommunityTransport } from "./transport"
import { CommunityWork } from "./work"
import { makeGlobalNode } from "../effect/app-node"
import { InstanceIdentityStore } from "../instance-identity-store"


export interface Posted {
  readonly message: CommunityMessage.Proven
  readonly stored: boolean
  readonly delivered: boolean
  readonly reason?: CommunityChannels.Rejection | "proof-unavailable" | undefined
}

export interface Interface {
  readonly post: (channel: string, body: string) => Effect.Effect<Posted>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/CommunityPost") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const channels = yield* CommunityChannels.Service
    const transport = yield* CommunityTransport.Service
    const identity = yield* InstanceIdentityStore.Service

    return Service.of({
      post: Effect.fn("CommunityPost.post")(function* (channel: string, body: string) {
        const signed = yield* CommunityMessage.sign({ channel, body }).pipe(
          Effect.provideService(InstanceIdentityStore.Service, identity),
        )
        const message = CommunityWork.prove(signed)
        if (message === undefined) return { message: { ...signed, nonce: 0 }, stored: false, delivered: false, reason: "proof-unavailable" }

        const recorded = yield* channels.record(channel, message)
        const stored = "stored" in recorded

        const delivered = stored ? yield* transport.publish(message) : false
        return { message, stored, delivered, ...("rejected" in recorded ? { reason: recorded.rejected } : {}) } satisfies Posted
      }),
    })
  }),
)

export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [InstanceIdentityStore.node, CommunityChannels.node, CommunityTransport.node],
})
