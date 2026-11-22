export * as CommunityTransport from "./transport"

import { Context, Effect, Layer, Schema } from "effect"
import { HttpClient, HttpClientRequest } from "effect/unstable/http"
import { CommunityChannels } from "./channels"
import { CommunityContacts } from "./contacts"
import { CommunityPeers } from "./peers"
import { CommunityTopic } from "./topic"
import { CommunityMessage } from "./message"
import { makeGlobalNode } from "../effect/app-node"
import { httpClient } from "../effect/app-node-platform"
import { CommunityConsent } from "./consent"
import { CommunityReach } from "./reach"
import { CommunityRoute } from "./route"
import { Offline } from "../offline"


export type State =
  | { readonly kind: "off"; readonly reason: "airgap" | "no-peers" | "not-joined" }
  | { readonly kind: "connecting" }
  | { readonly kind: "online"; readonly peers: number }

export interface Interface {
  readonly state: () => Effect.Effect<State>
  readonly publish: (message: CommunityMessage.Proven) => Effect.Effect<boolean>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/CommunityTransport") {}

export const INBOUND_PATH = "/api/community/inbound"

export const MAX_PEER_RESPONSE_BYTES = 4 * 1024 * 1024

export const MAX_ANSWER_BYTES = 64 * 1024

export const answerTooLarge = (
  headers: Readonly<Record<string, string | undefined>>,
  ceiling: number = MAX_PEER_RESPONSE_BYTES,
): boolean => {
  const declared = Number(headers["content-length"])
  return !Number.isFinite(declared) || declared > ceiling
}

export interface PeerDial<A, I> {
  readonly http: HttpClient.HttpClient
  readonly route: string
  readonly path: string
  readonly schema: Schema.Codec<A, I>
  readonly timeoutMs: number
  readonly ceilingBytes: number
  readonly body?: unknown
  readonly method?: "POST" | "GET"
}

export type PeerAnswer<A> =
  | { readonly kind: "answered"; readonly value: A }
  | { readonly kind: "refused"; readonly status: number }
  | { readonly kind: "unreachable" }

export const askPeerAnswer = <A, I>(input: PeerDial<A, I>): Effect.Effect<PeerAnswer<A>> => {
  const url = `${input.route.replace(/\/+$/, "")}${input.path}`
  const request =
    (input.method ?? "POST") === "GET"
      ? HttpClientRequest.get(url)
      : HttpClientRequest.post(url).pipe(HttpClientRequest.bodyJsonUnsafe(input.body))
  return input.http.execute(request).pipe(
    Effect.timeout(input.timeoutMs),
    Effect.flatMap((response): Effect.Effect<PeerAnswer<A>, unknown> => {
      if (response.status === 429 || response.status === 503)
        return Effect.succeed({ kind: "refused", status: response.status })
      if (answerTooLarge(response.headers, input.ceilingBytes)) return Effect.fail(new Error("peer answer too large"))
      return response.json.pipe(
        Effect.flatMap((json) => Schema.decodeUnknownEffect(input.schema)(json)),
        Effect.map((value): PeerAnswer<A> => ({ kind: "answered", value })),
      )
    }),
    Effect.catchCause(() => Effect.succeed<PeerAnswer<A>>({ kind: "unreachable" })),
  )
}

export const askPeerJson = <A, I>(input: PeerDial<A, I>): Effect.Effect<A | undefined> =>
  askPeerAnswer(input).pipe(Effect.map((answer) => (answer.kind === "answered" ? answer.value : undefined)))

export const typedRoutes = (address: string): string[] => {
  const trimmed = address.trim()
  if (trimmed === "") return []
  const already = CommunityRoute.dialable(trimmed)
  if (already !== undefined) return [already]
  if (!/^[A-Za-z0-9._\-]+(:\d{1,5})?(\/.*)?$/.test(trimmed)) return []
  return CommunityRoute.dialableAll([`https://${trimmed}`, `http://${trimmed}`])
}

export const httpRoutes = (routes: readonly string[]): string[] => CommunityRoute.dialableAll(routes)

const PER_PEER_TIMEOUT_MS = 8_000

const FANOUT = 8

export const MAX_PUBLISH_TARGETS = 64

export const PUBLISH_TOTAL_MS = 15_000

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const offline = yield* Offline.Service
    const speaks = () => CommunityConsent.participates(CommunityConsent.currentGate())
    const contacts = yield* CommunityContacts.Service
    const peers = yield* CommunityPeers.Service
    const http = yield* HttpClient.HttpClient

    const reachable = Effect.fn("CommunityTransportHttp.reachable")(function* (limit?: number) {
      return yield* CommunityReach.reachable({ contacts, peers, ...(limit === undefined ? {} : { limit }) })
    })

    const state = Effect.fn("CommunityTransportHttp.state")(function* () {
      if (CommunityConsent.currentGate().airgap) return { kind: "off", reason: "airgap" } as const
      if (!speaks()) return { kind: "off", reason: "not-joined" } as const
      const peers = yield* reachable()
      const distinct = new Set(peers.map((peer) => peer.networkID))
      return distinct.size === 0
        ? ({ kind: "off", reason: "no-peers" } as const)
        : ({ kind: "online", peers: distinct.size } as const)
    })

    return Service.of({
      state,

      publish: Effect.fn("CommunityTransportHttp.publish")(function* (message: CommunityMessage.Proven) {
        if (!speaks()) return false
        const peers = yield* reachable(MAX_PUBLISH_TARGETS)
        if (peers.length === 0) return false

        const body = { topic: CommunityTopic.topicOf(message.channel), message }

        const attempts = yield* Effect.all(
          peers.map((peer) =>
            http
              .execute(
                HttpClientRequest.post(`${peer.route.replace(/\/+$/, "")}${INBOUND_PATH}`).pipe(
                  HttpClientRequest.bodyJsonUnsafe(body),
                ),
              )
              .pipe(
                Effect.timeout(PER_PEER_TIMEOUT_MS),
                Effect.map((response) => response.status >= 200 && response.status < 300),
                Effect.catchCause(() => Effect.succeed(false)),
              ),
          ),
          { concurrency: FANOUT },
        ).pipe(
          Effect.timeoutOrElse({
            duration: PUBLISH_TOTAL_MS,
            orElse: () => Effect.succeed([] as boolean[]),
          }),
        )

        return attempts.some((accepted) => accepted)
      }),
    })
  }),
)

export const node = makeGlobalNode({ service: Service, layer, deps: [
    CommunityConsent.node,
  Offline.node,
  CommunityChannels.node,
  CommunityContacts.node,
  CommunityPeers.node,
  httpClient,
] })
