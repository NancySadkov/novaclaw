export * as CommunityStanding from "./standing"

import { Effect } from "effect"
import { CommunityContacts } from "./contacts"
import { CommunityObservation } from "./observation"
import { CommunityPeers } from "./peers"

export type Rung = "own" | "doorman" | "vouched" | "stranger"

export const RUNGS: ReadonlyArray<Rung> = ["own", "doorman", "vouched", "stranger"]

export interface Stores {
  readonly contacts: CommunityContacts.Interface
  readonly peers: CommunityPeers.Interface
  readonly observations: CommunityObservation.Interface
}

export const rungOf = (stores: Stores, networkID: string): Effect.Effect<Rung> =>
  Effect.gen(function* () {
    if (yield* stores.observations.has(networkID)) return "own"

    const contact = yield* stores.contacts.get(networkID)
    if (contact?.trust !== undefined && contact.trust > 0) return "doorman"

    const row = yield* stores.peers.get(networkID)
    if (row?.introducedBy !== undefined) {
      const introducer = yield* stores.contacts.get(row.introducedBy)
      if (introducer?.trust !== undefined && introducer.trust > 0) return "vouched"
    }

    return "stranger"
  })

export const hasStanding = (stores: Stores): Effect.Effect<boolean> =>
  Effect.map(stores.contacts.list(), (contacts) => contacts.length > 0)
