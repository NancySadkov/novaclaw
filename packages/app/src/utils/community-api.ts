import type { ServerConnection } from "@/context/server"
import { instanceFetch } from "./instance-fetch"


export interface CommunityContact {
  readonly networkID: string
  readonly petname?: string
  readonly trust?: number
  readonly formerIDs?: readonly string[]
  readonly routes: readonly string[]
  readonly lastSeenAt?: number
  readonly blocked: boolean
  readonly addedAt: number
}

export interface CommunityChannel {
  readonly name: string
  readonly muted: boolean
  readonly listed: boolean
}

export interface CommunityMessage {
  readonly id: string
  readonly channel: string
  readonly author: string
  readonly at: number
  readonly receivedAt: number
  readonly body: string
}

export type CommunityTransportState =
  | { readonly kind: "off"; readonly reason: "airgap" | "no-peers" | "not-joined" }
  | { readonly kind: "connecting" }
  | { readonly kind: "online"; readonly peers: number }


export function communityTransportState(server: ServerConnection.HttpBase) {
  return instanceFetch<CommunityTransportState>(server, { route: "api/community/transport" })
}

export function communityContacts(server: ServerConnection.HttpBase) {
  return instanceFetch<CommunityContact[]>(server, { route: "api/community/contact" })
}

export function communityAddContact(
  server: ServerConnection.HttpBase,
  input: {
    readonly networkID: string
    readonly petname?: string
    readonly routes?: readonly string[]
    readonly trust?: number
  },
) {
  return instanceFetch<CommunityContact>(server, { route: "api/community/contact", method: "POST", body: input })
}

export function communitySetBlocked(server: ServerConnection.HttpBase, networkID: string, blocked: boolean) {
  return instanceFetch<boolean>(server, {
    route: `api/community/contact/${encodeURIComponent(networkID)}/block`,
    method: "POST",
    body: { blocked },
  })
}

export function communityForgetContact(server: ServerConnection.HttpBase, networkID: string) {
  return instanceFetch<boolean>(server, {
    route: `api/community/contact/${encodeURIComponent(networkID)}`,
    method: "DELETE",
  })
}

export function communityChannels(server: ServerConnection.HttpBase) {
  return instanceFetch<CommunityChannel[]>(server, { route: "api/community/channel" })
}

export function communityJoinChannel(server: ServerConnection.HttpBase, name: string) {
  return instanceFetch<CommunityChannel[]>(server, { route: "api/community/channel", method: "POST", body: { name } })
}

export function communityDiscover(server: ServerConnection.HttpBase, addresses?: readonly string[]) {
  return instanceFetch<{
    readonly learned: number
    readonly asked: number
    readonly peers: number
    readonly seedsAsked: boolean
    readonly seedsFound: number
    readonly refused?: readonly string[]
  }>(server, {
    route: "api/community/discover",
    method: "POST",
    body: addresses === undefined ? {} : { addresses },
  })
}

export function communityDoorman(
  server: ServerConnection.HttpBase,
  input: { readonly address: string; readonly trust: number; readonly petname?: string },
) {
  return instanceFetch<{ readonly found: boolean; readonly networkID?: string }>(server, {
    route: "api/community/doorman",
    method: "POST",
    body: { ...input },
  })
}

export function communityRotate(server: ServerConnection.HttpBase) {
  return instanceFetch<{ readonly networkID: string; readonly told: number }>(server, {
    route: "api/community/rotate",
    method: "POST",
  })
}

export interface CommunityServiceOffer {
  readonly kind: string
  readonly endpoint: string
  readonly models: readonly string[]
  readonly price: string
  readonly payTo: string
  readonly from: string
  readonly at: number
  readonly signature: string
}

export function communityOffers(server: ServerConnection.HttpBase) {
  return instanceFetch<CommunityServiceOffer[]>(server, { route: "api/community/offers" })
}

export type CommunityRefusal = "never_consented" | "switched_off" | "airgap"

export function communityParticipation(server: ServerConnection.HttpBase) {
  return instanceFetch<{
    readonly participating: boolean
    readonly consented: boolean
    readonly enabled: boolean
    readonly refusals: ReadonlyArray<CommunityRefusal>
    readonly answers: {
      readonly enabled: boolean
      readonly perDay: number
      readonly today: number
    }
    readonly announce?: string
    readonly announceConfirmed?: boolean
    readonly announceReason?: string
    readonly networkID: string
    readonly name?: string
    readonly welcomed: boolean
  }>(server, { route: "api/community/participation" })
}

export interface CommunityInstance {
  readonly networkID: string
  readonly petname?: string
  readonly name?: string
  readonly source?: string
  readonly introducedBy?: string
  readonly routes: readonly string[]
  readonly lastSeenAt?: number
  readonly verifiedAt?: number
  readonly contact: boolean
  readonly blocked: boolean
  readonly trust?: number
}

export function communityInstances(server: ServerConnection.HttpBase) {
  return instanceFetch<CommunityInstance[]>(server, { route: "api/community/instances" })
}

export function communityVerifyInstance(server: ServerConnection.HttpBase, networkID: string) {
  return instanceFetch<{
    readonly verified: boolean
    readonly route?: string
    readonly name?: string
    readonly reason?: string
  }>(server, {
    route: `api/community/instances/${encodeURIComponent(networkID)}/verify`,
    method: "POST",
    body: {},
  })
}

export interface CommunityAnnouncement {
  readonly id: string
  readonly key: string
  readonly at: number
  readonly title: string
  readonly body: string
  readonly signature: string
  readonly receivedAt: number
}

export function communityAnnouncements(server: ServerConnection.HttpBase) {
  return instanceFetch<CommunityAnnouncement[]>(server, { route: "api/community/announcement" })
}

export function communitySetParticipation(
  server: ServerConnection.HttpBase,
  value: {
    readonly consented?: boolean
    readonly enabled?: boolean
    readonly answers?: { readonly enabled?: boolean; readonly perDay?: number }
    readonly announce?: string
    readonly name?: string
    readonly welcomed?: boolean
  },
) {
  return instanceFetch<unknown>(server, { route: "config", method: "PATCH", body: { community: value } })
}

export function communityMyOffer(server: ServerConnection.HttpBase) {
  return instanceFetch<{ readonly offer?: CommunityServiceOffer; readonly servable: boolean }>(server, {
    route: "api/community/offer/mine",
  })
}

export function communityPublishOffer(
  server: ServerConnection.HttpBase,
  input: {
    readonly endpoint: string
    readonly models: readonly string[]
    readonly price: string
    readonly payTo?: string
  },
) {
  return instanceFetch<CommunityServiceOffer>(server, {
    route: "api/community/offer/mine",
    method: "POST",
    body: input,
  })
}

export function communityWithdrawOffer(server: ServerConnection.HttpBase) {
  return instanceFetch<boolean>(server, { route: "api/community/offer/mine", method: "DELETE" })
}

export interface CommunityDirectMessage {
  readonly id: string
  readonly peer: string
  readonly direction: string
  readonly kind?: string
  readonly body: string
  readonly at: number
  readonly receivedAt: number
}

export function communityConversations(server: ServerConnection.HttpBase) {
  return instanceFetch<string[]>(server, { route: "api/community/direct" })
}

export function communityDirectHistory(server: ServerConnection.HttpBase, networkID: string) {
  return instanceFetch<CommunityDirectMessage[]>(server, {
    route: `api/community/direct/${encodeURIComponent(networkID)}/history`,
  })
}

export function communitySendDirect(server: ServerConnection.HttpBase, networkID: string, body: string) {
  return instanceFetch<{
    readonly sent: boolean
    readonly reason?: string
    readonly detail?: string
    readonly agent?: string
  }>(server, {
    route: `api/community/direct/${encodeURIComponent(networkID)}`,
    method: "POST",
    body: { body },
  })
}

export function communityFilters(server: ServerConnection.HttpBase) {
  return instanceFetch<string[]>(server, { route: "api/community/filter" })
}

export function communityAddFilter(server: ServerConnection.HttpBase, pattern: string) {
  return instanceFetch<boolean>(server, { route: "api/community/filter", method: "POST", body: { pattern } })
}

export function communityRemoveFilter(server: ServerConnection.HttpBase, pattern: string) {
  return instanceFetch<boolean>(server, { route: "api/community/filter", method: "DELETE", body: { pattern } })
}

export function communityArchivedChannels(server: ServerConnection.HttpBase) {
  return instanceFetch<{ readonly name: string; readonly messages: number }[]>(server, {
    route: "api/community/channel/archived",
  })
}

export function communityLeaveChannel(server: ServerConnection.HttpBase, name: string) {
  return instanceFetch<boolean>(server, {
    route: `api/community/channel/${encodeURIComponent(name)}`,
    method: "DELETE",
  })
}

export function communityMuteChannel(server: ServerConnection.HttpBase, name: string, muted: boolean) {
  return instanceFetch<boolean>(server, {
    route: `api/community/channel/${encodeURIComponent(name)}/mute`,
    method: "POST",
    body: { muted },
  })
}

export function communityListChannel(server: ServerConnection.HttpBase, name: string, listed: boolean) {
  return instanceFetch<boolean>(server, {
    route: `api/community/channel/${encodeURIComponent(name)}/listed`,
    method: "POST",
    body: { listed },
  })
}

export function communityNearbyChannels(server: ServerConnection.HttpBase) {
  return instanceFetch<string[]>(server, { route: "api/community/nearby" })
}

export function communityPost(server: ServerConnection.HttpBase, channel: string, body: string) {
  return instanceFetch<{ id: string; stored: boolean; delivered: boolean }>(server, {
    route: `api/community/channel/${encodeURIComponent(channel)}/post`,
    method: "POST",
    body: { body },
  })
}

export function communityChannelHistory(server: ServerConnection.HttpBase, name: string) {
  return instanceFetch<{
    readonly messages: CommunityMessage[]
    readonly hidden: number
    readonly held: number
  }>(server, {
    route: `api/community/channel/${encodeURIComponent(name)}/history`,
  })
}

export function communityChannelSync(server: ServerConnection.HttpBase, name: string) {
  return instanceFetch<{ readonly peers: number; readonly fetched: number }>(server, {
    route: `api/community/channel/${encodeURIComponent(name)}/sync`,
    method: "POST",
    body: {},
  })
}
