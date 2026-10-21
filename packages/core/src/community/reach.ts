export * as CommunityReach from "./reach"

import { Effect } from "effect"
import { CommunityContacts } from "./contacts"
import { CommunityPeers } from "./peers"
import { CommunityRoute } from "./route"


export interface Reachable {
  readonly networkID: string
  readonly route: string
}

export const reachable = Effect.fn("CommunityReach.reachable")(function* (input: {
  readonly contacts: CommunityContacts.Interface
  readonly peers: CommunityPeers.Interface
  readonly limit?: number
  readonly only?: string
}) {
  const { contacts, peers } = input
  const blocked = new Set(
    (yield* contacts.list()).filter((entry) => entry.blocked === true).map((entry) => entry.networkID),
  )
  const known = yield* contacts.bootstrap()
  const learned = yield* peers.list()

  const out: Reachable[] = []
  const already = new Set<string>()
  for (const entry of [...known, ...learned]) {
    if (blocked.has(entry.networkID)) continue
    if (input.only !== undefined && entry.networkID !== input.only) continue
    for (const route of CommunityRoute.dialableAll(entry.routes)) {
      if (already.has(route)) continue
      already.add(route)
      out.push({ networkID: entry.networkID, route })
    }
  }
  return input.limit === undefined ? out : out.slice(0, input.limit)
})

export const routesFor = Effect.fn("CommunityReach.routesFor")(function* (input: {
  readonly contacts: CommunityContacts.Interface
  readonly peers: CommunityPeers.Interface
  readonly to: string
}) {
  return (yield* reachable({ contacts: input.contacts, peers: input.peers, only: input.to })).map(
    (entry) => entry.route,
  )
})
