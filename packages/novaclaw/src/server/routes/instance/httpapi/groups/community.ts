import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { InvalidRequestError } from "../errors"
import { Authorization } from "../middleware/authorization"
import { PeerDoor } from "../middleware/peer-door"
import { described } from "./metadata"


export const CommunityContact = Schema.Struct({
  networkID: Schema.String,
  petname: Schema.optional(Schema.String),
  trust: Schema.optional(Schema.Finite),
  formerIDs: Schema.optional(Schema.Array(Schema.String)),
  routes: Schema.Array(Schema.String),
  lastSeenAt: Schema.optional(Schema.Finite),
  blocked: Schema.Boolean,
  addedAt: Schema.Finite,
})

export const CommunityTransportState = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("off"), reason: Schema.Literals(["airgap", "no-peers", "not-joined"]) }),
  Schema.Struct({ kind: Schema.Literal("connecting") }),
  Schema.Struct({ kind: Schema.Literal("online"), peers: Schema.Finite }),
])

const PeerOffer = Schema.Struct({
  kind: Schema.String,
  endpoint: Schema.String,
  models: Schema.Array(Schema.String),
  price: Schema.String,
  payTo: Schema.String,
  from: Schema.String,
  at: Schema.Finite,
  signature: Schema.String,
})

export const CommunityChannel = Schema.Struct({
  name: Schema.String,
  muted: Schema.Boolean,
  listed: Schema.Boolean,
})

export const CommunityMessageInfo = Schema.Struct({
  id: Schema.String,
  channel: Schema.String,
  author: Schema.String,
  at: Schema.Finite,
  receivedAt: Schema.Finite,
  body: Schema.String,
})

const AddContact = Schema.Struct({
  networkID: Schema.String,
  petname: Schema.optional(Schema.String),
  routes: Schema.optional(Schema.Array(Schema.String)),
  trust: Schema.optional(Schema.Finite),
})

const PostResult = Schema.Struct({
  id: Schema.String,
  stored: Schema.Boolean,
  delivered: Schema.Boolean,
})

const ContactParams = Schema.Struct({ networkID: Schema.String })
const BlockPayload = Schema.Struct({ blocked: Schema.Boolean })
const ChannelParams = Schema.Struct({ name: Schema.String })

export const CommunityPaths = {
  contacts: "/api/community/contact",
  contact: "/api/community/contact/:networkID",
  contactBlock: "/api/community/contact/:networkID/block",
  transport: "/api/community/transport",
  participation: "/api/community/participation",
  channels: "/api/community/channel",
  channel: "/api/community/channel/:name",
  channelMute: "/api/community/channel/:name/mute",
  channelListed: "/api/community/channel/:name/listed",
  channelsNearby: "/api/community/nearby",
  filters: "/api/community/filter",
  searchChannels: "/api/community/search-channels",
  directSend: "/api/community/direct/:networkID",
  directHistory: "/api/community/direct/:networkID/history",
  directList: "/api/community/direct",
  offerMine: "/api/community/offer/mine",
  offersKnown: "/api/community/offers",
  discover: "/api/community/discover",
  rotate: "/api/community/rotate",
  channelsArchived: "/api/community/channel/archived",
  channelHistory: "/api/community/channel/:name/history",
  channelPost: "/api/community/channel/:name/post",
  channelSync: "/api/community/channel/:name/sync",
  instances: "/api/community/instances",
  instanceVerify: "/api/community/instances/:networkID/verify",
  announcements: "/api/community/announcement",
} as const

export const CommunityInstance = Schema.Struct({
  networkID: Schema.String,
  petname: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  source: Schema.optional(Schema.String),
  introducedBy: Schema.optional(Schema.String),
  routes: Schema.Array(Schema.String),
  lastSeenAt: Schema.optional(Schema.Finite),
  verifiedAt: Schema.optional(Schema.Finite),
  contact: Schema.Boolean,
  blocked: Schema.Boolean,
  trust: Schema.optional(Schema.Finite),
})

export const CommunityAnnouncementInfo = Schema.Struct({
  id: Schema.String,
  key: Schema.String,
  at: Schema.Finite,
  title: Schema.String,
  body: Schema.String,
  signature: Schema.String,
  receivedAt: Schema.Finite,
})

export const CommunityApi = HttpApi.make("community").add(
  HttpApiGroup.make("community")
    .add(
      HttpApiEndpoint.get("contactList", CommunityPaths.contacts, {
        success: described(Schema.Array(CommunityContact), "Every known contact, blocked ones included"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.contact.list",
          summary: "List contacts",
          description:
            "The instance's address book. It doubles as the bootstrap set: any one live contact is a complete entry point to the network, which is why it needs no seed list from us.",
        }),
      ),
      HttpApiEndpoint.post("contactAdd", CommunityPaths.contacts, {
        payload: AddContact,
        success: described(CommunityContact, "The stored contact"),
        error: InvalidRequestError,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.contact.add",
          summary: "Add a contact",
          description:
            "Add a peer by its network identity. Rejected unless the id parses as a public key: a contact that cannot verify a signature is one that silently never will.",
        }),
      ),
      HttpApiEndpoint.delete("contactForget", CommunityPaths.contact, {
        params: ContactParams,
        success: described(Schema.Boolean, "True when a contact was removed"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.contact.forget",
          summary: "Forget a contact",
          description: "Remove a peer from the address book. Does not delete anything they said.",
        }),
      ),
      HttpApiEndpoint.post("contactBlock", CommunityPaths.contactBlock, {
        params: ContactParams,
        payload: BlockPayload,
        success: described(Schema.Boolean, "True when the contact's blocked state changed"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.contact.block",
          summary: "Block or unblock a contact",
          description:
            "With no moderator anywhere, blocking is the only power a user has over what they receive. Blocked authors are dropped as messages arrive, not hidden after being stored.",
        }),
      ),
      HttpApiEndpoint.get("transportState", CommunityPaths.transport, {
        success: described(CommunityTransportState, "Whether a transport can currently carry messages"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.transport.state",
          summary: "Transport state",
          description:
            "Report whether the community network can carry messages. `off` carries a reason, and the three are genuinely different situations a caller must not merge: `not-joined` (this instance has never accepted what joining costs, so it does not reach out at all), `airgap` (its owner switched the network off), and `no-peers` (willing and able, but it knows nobody to dial — the one a user can fix in a minute).",
        }),
      ),
      HttpApiEndpoint.get("channelList", CommunityPaths.channels, {
        success: described(Schema.Array(CommunityChannel), "Channels this instance has joined"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.channel.list",
          summary: "List joined channels",
          description: "The channels this instance subscribes to.",
        }),
      ),
      HttpApiEndpoint.post("communityRotate", CommunityPaths.rotate, {
        success: described(
          Schema.Struct({ networkID: Schema.String, told: Schema.Finite }),
          "The new identity, and how many peers were told",
        ),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.rotate",
          summary: "Move to a new key, and tell everyone",
          description:
            "Issues a new identity plus a successor statement signed by the OLD key, then tells every reachable peer and collects the rotations they know. Contacts follow the statement, so people who know you keep knowing you and your history keeps its author. ⚠️ It CANNOT recover a stolen key: whoever holds the secret can rotate exactly as easily as you, and faster, since they need not notice the theft first. This is for planned moves.",
        }),
      ),
      HttpApiEndpoint.post("communityDoorman", "/api/community/doorman", {
        payload: Schema.Struct({
          address: Schema.String,
          trust: Schema.Finite,
          petname: Schema.optional(Schema.String),
        }),
        success: described(
          Schema.Struct({
            found: Schema.Boolean,
            networkID: Schema.optional(Schema.String),
          }),
          "Who lives at that address, now recorded as a contact with the trust the user declared",
        ),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.doorman",
          summary: "Add a doorman by address, with a declared level of trust",
          description:
            "Joining needs no doorman - the network is reachable by LAN, by DNS seed and by peer exchange. This is the OTHER path: naming a host you actually trust and saying how far, which is what the trust ladder is built from and what matters once transactions are involved. It is also the guarantee that the seeds are a convenience rather than a dependency: when every default door is shut, this one still opens.",
        }),
      ),
      HttpApiEndpoint.post("communityDiscover", CommunityPaths.discover, {
        payload: Schema.Struct({ addresses: Schema.optional(Schema.Array(Schema.String)) }),
        success: described(
          Schema.Struct({
            learned: Schema.Finite,
            asked: Schema.Finite,
            peers: Schema.Finite,
            seedsAsked: Schema.Boolean,
            seedsFound: Schema.Finite,
            announcements: Schema.optional(Schema.Finite),
            refused: Schema.optional(Schema.Array(Schema.String)),
          }),
          "How many peers were learned, how many are now known, and whether the seed door answered",
        ),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.discover",
          summary: "Find other instances",
          description:
            "Runs every bootstrap source at once: instances advertising on this LAN, any addresses supplied, and peer exchange with everyone already reachable. Plurality is the point — if one source dies, the others still reach a live network, which is why no single seed list can switch this off. Addresses are enough: an instance tells us its own key, so nobody has to type one.",
        }),
      ),
      HttpApiEndpoint.get("channelArchived", CommunityPaths.channelsArchived, {
        success: described(
          Schema.Array(Schema.Struct({ name: Schema.String, messages: Schema.Finite })),
          "Channels whose messages we hold but no longer subscribe to",
        ),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.channel.archived",
          summary: "Channels you left but still have history for",
          description:
            "Leaving keeps a channel's messages. Without this the only way back to them is to retype the name exactly — a value the user has no way to know, for a room we are still holding on disk.",
        }),
      ),
      HttpApiEndpoint.post("channelJoin", CommunityPaths.channels, {
        payload: Schema.Struct({ name: Schema.String }),
        success: described(Schema.Array(CommunityChannel), "Channels after joining"),
        error: InvalidRequestError,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.channel.join",
          summary: "Join a channel",
          description:
            "Subscribe to a channel by name. A name is only a hash — nobody owns one, and joining grants nothing but a topic to listen on.",
        }),
      ),
      HttpApiEndpoint.delete("channelLeave", CommunityPaths.channel, {
        params: ChannelParams,
        success: described(Schema.Boolean, "True when this instance was subscribed and now is not"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.channel.leave",
          summary: "Leave a channel",
          description:
            "Stop subscribing. History SURVIVES: deleting it would make leaving a destructive act nobody asked for, and rejoining would show an empty room the user knows had messages in it.",
        }),
      ),
      HttpApiEndpoint.post("channelMute", CommunityPaths.channelMute, {
        params: ChannelParams,
        payload: Schema.Struct({ muted: Schema.Boolean }),
        success: described(Schema.Boolean, "True when the channel's muted state changed"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.channel.mute",
          summary: "Mute or unmute a channel",
          description:
            "Muting keeps the subscription and quiets the UI — distinct from leaving. With no moderator, a user's own attention is the only thing they control, and a channel worth keeping is not always a channel worth being interrupted by.",
        }),
      ),
      HttpApiEndpoint.post("channelListed", CommunityPaths.channelListed, {
        params: ChannelParams,
        payload: Schema.Struct({ listed: Schema.Boolean }),
        success: described(Schema.Boolean, "True when the channel's listing changed"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.channel.listed",
          summary: "Let others see you are in this channel",
          description:
            "Discovery and privacy are one question asked from two sides, and this is the user answering it. Unlisted is the default for every channel except the one everybody is in, because the default here is a disclosure rather than a convenience.",
        }),
      ),
      HttpApiEndpoint.get("filterList", CommunityPaths.filters, {
        success: described(Schema.Array(Schema.String), "Words the user does not want to read"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.filter.list",
          summary: "What you have chosen not to see",
          description:
            "Your own words. With no moderator anywhere, blocking a person and muting a topic are the two powers a user has, and this is the second. It hides at READ, so removing a rule brings the messages back.",
        }),
      ),
      HttpApiEndpoint.post("filterAdd", CommunityPaths.filters, {
        payload: Schema.Struct({ pattern: Schema.String }),
        success: described(Schema.Boolean, "True when a new rule was added"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.filter.add",
          summary: "Hide messages containing this",
          description:
            "Matched as a plain, case-insensitive substring — never a regular expression, because a pattern that backtracks catastrophically would hang every channel read for the person who typed it.",
        }),
      ),
      HttpApiEndpoint.delete("filterRemove", CommunityPaths.filters, {
        payload: Schema.Struct({ pattern: Schema.String }),
        success: described(Schema.Boolean, "True when a rule was removed"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.filter.remove",
          summary: "Stop hiding it",
          description: "The messages come back — they were never dropped, only hidden.",
        }),
      ),
      HttpApiEndpoint.get("channelsNearby", CommunityPaths.channelsNearby, {
        success: described(Schema.Array(Schema.String), "Channels reachable peers advertise that we are not in"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.channel.nearby",
          summary: "Channels the instances you can reach advertise",
          description:
            "ONE HOP, deliberately: it asks the instances already reachable rather than implying the whole network answered. Multi-hop throttled broadcast is a separate, larger mechanism.",
        }),
      ),
      HttpApiEndpoint.get("communityParticipation", CommunityPaths.participation, {
        success: described(
          Schema.Struct({
            participating: Schema.Boolean,
            consented: Schema.Boolean,
            enabled: Schema.Boolean,
            refusals: Schema.Array(Schema.Literals(["never_consented", "switched_off", "airgap"])),
            answers: Schema.Struct({
              enabled: Schema.Boolean,
              perDay: Schema.Finite,
              today: Schema.Finite,
            }),
            announce: Schema.optional(Schema.String),
            announceConfirmed: Schema.optional(Schema.Boolean),
            announceReason: Schema.optional(Schema.String),
            name: Schema.optional(Schema.String),
            networkID: Schema.String,
            welcomed: Schema.Boolean,
          }),
          "Whether this instance is on the network, and every reason it is not",
        ),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.participation",
          summary: "Whether this instance has joined the community",
          description:
            "An ARRAY of refusals rather than one reason: airgapped AND never-asked is a real state, and reporting only one would send the user to fix something that would not help.",
        }),
      ),
      HttpApiEndpoint.get("offerMineRead", CommunityPaths.offerMine, {
        success: described(
          Schema.Struct({
            offer: Schema.optional(PeerOffer),
            servable: Schema.Boolean,
          }),
          "This instance's own offer, servable or not",
        ),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.offer.mine",
          summary: "What this instance offers",
          description:
            "The owner's own view. `servable: false` with an offer present means it is stored but the current rules refuse it — an endpoint or payment address an older build accepted — so peers are being served nothing.",
        }),
      ),
      HttpApiEndpoint.post("offerPublish", CommunityPaths.offerMine, {
        payload: Schema.Struct({
          endpoint: Schema.String,
          models: Schema.Array(Schema.String),
          price: Schema.String,
          payTo: Schema.optional(Schema.String),
        }),
        success: described(PeerOffer, "The signed offer, as peers will see it"),
        error: InvalidRequestError,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.offer.publish",
          summary: "Offer a model server to the network",
          description:
            "Signs and stores what this instance offers. `price` is your own words and `payTo` is a Lightning address others can copy — this software generates no invoice, tracks no balance, counts no usage and settles nothing. Whatever is agreed happens between two people, in their own wallets.",
        }),
      ),
      HttpApiEndpoint.delete("offerWithdraw", CommunityPaths.offerMine, {
        success: described(Schema.Boolean, "True once nothing is offered"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.offer.withdraw",
          summary: "Stop offering",
          description:
            "Removes this instance's offer. Peers that already collected it keep their copy until they refresh.",
        }),
      ),
      HttpApiEndpoint.get("offersKnown", CommunityPaths.offersKnown, {
        success: described(Schema.Array(PeerOffer), "Offers collected from peers"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.offer.known",
          summary: "Model servers other people offer",
          description:
            "Each one verified against its signer, so an endpoint cannot have been rewritten in transit. Authenticity is all a signature buys: whether the endpoint exists, serves what it claims, or is still there in an hour are separate questions nothing here answers.",
        }),
      ),
      HttpApiEndpoint.post("directSend", CommunityPaths.directSend, {
        params: ContactParams,
        payload: Schema.Struct({ body: Schema.String }),
        success: described(
          Schema.Struct({
            sent: Schema.Boolean,
            reason: Schema.optional(Schema.String),
            detail: Schema.optional(Schema.String),
            agent: Schema.optional(Schema.String),
          }),
          "Whether their instance confirmed it with a signed receipt, and if not, why — your own copy is kept either way",
        ),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.direct.send",
          summary: "Send a direct message",
          description:
            "Fetches the recipient's sealing key from their OWN instance and verifies it against their identity before sealing — taking that key from anywhere else is the substitution attack, where the send succeeds, the ciphertext is valid, and only an unchecked signature would have shown anything wrong. Your copy is stored whether or not it was delivered.",
        }),
      ),
      HttpApiEndpoint.get("directHistory", CommunityPaths.directHistory, {
        params: ContactParams,
        success: described(
          Schema.Array(
            Schema.Struct({
              id: Schema.String,
              peer: Schema.String,
              direction: Schema.String,
              kind: Schema.String,
              body: Schema.String,
              at: Schema.Finite,
              receivedAt: Schema.Finite,
            }),
          ),
          "The conversation with one person, most recent first",
        ),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.direct.history",
          summary: "Read a conversation",
          description:
            "Plaintext, from this instance's own store. The seal protects the WIRE; the disk is protected by the machine — an instance cannot reopen what it sent, because the key that sealed it was discarded, so its own copy is the only one it will ever have.",
        }),
      ),
      HttpApiEndpoint.get("directList", CommunityPaths.directList, {
        success: described(Schema.Array(Schema.String), "Everyone this instance has exchanged a DM with"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.direct.list",
          summary: "List conversations",
          description: "The peers there is a conversation with.",
        }),
      ),
      HttpApiEndpoint.post("searchChannels", CommunityPaths.searchChannels, {
        payload: Schema.Struct({ terms: Schema.String }),
        success: described(Schema.Array(Schema.String), "Channels found across the network"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.search",
          summary: "Search the network for channels",
          description:
            "Asks a few peers first and widens only if too few answers come back, so a query that is going to be answered costs almost nothing. Reaches beyond directly-connected instances, unlike the one-hop `nearby` list.",
        }),
      ),
      HttpApiEndpoint.post("channelPost", CommunityPaths.channelPost, {
        params: ChannelParams,
        payload: Schema.Struct({ body: Schema.String }),
        success: described(PostResult, "Whether the message was stored, and whether anything took it"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.channel.post",
          summary: "Say something in a channel",
          description:
            "Sign a message as this instance, store it locally, then offer it to the transport. Storing happens FIRST, so a missing or offline transport costs an audience and never the message.",
        }),
      ),
      HttpApiEndpoint.get("channelHistory", CommunityPaths.channelHistory, {
        params: ChannelParams,
        success: described(
          Schema.Struct({
            messages: Schema.Array(CommunityMessageInfo),
            hidden: Schema.Finite,
            held: Schema.Finite,
          }),
          "One page of messages, most recently RECEIVED first, how many the user's own filters hid, and how many the room HOLDS",
        ),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.channel.history",
          summary: "Read a channel's history",
          description:
            "Gossip only reaches whoever is online, so this local log is what makes a channel readable by someone who was away. Ordered by receive time, never by the author's own claimed timestamp. `hidden` counts what the user's own filter rules removed — reported rather than silent, because a channel that looks empty because of a forgotten rule is indistinguishable from one nobody posts in. `held` is how many the room stores in total: `messages` is ONE PAGE of at most 200, and retention keeps far more, so a caller that treats the page as the whole log will under-report a busy room.",
        }),
      ),
      HttpApiEndpoint.get("instanceList", CommunityPaths.instances, {
        success: described(Schema.Array(CommunityInstance), "Every instance this one knows, with what it proved"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.instance.list",
          summary: "Instances this one knows",
          description:
            "Contacts and peers merged into one list. verifiedAt is set ONLY when the instance answered a fresh random challenge signed with its key — being heard of through peer exchange or answering an unsigned request does not count. name is what the instance calls itself, signed by it; petname is what you call it.",
        }),
      ),
      HttpApiEndpoint.post("instanceVerify", CommunityPaths.instanceVerify, {
        params: ContactParams,
        payload: Schema.Struct({}),
        success: described(
          Schema.Struct({
            verified: Schema.Boolean,
            route: Schema.optional(Schema.String),
            name: Schema.optional(Schema.String),
            reason: Schema.optional(Schema.String),
          }),
          "Whether the instance proved its key just now, and at which address",
        ),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.instance.verify",
          summary: "Check an instance's identity now",
          description:
            "Sends a fresh random challenge to each known address and accepts only an answer signed by that instance's key. A failure says why: nothing answered, its Swarm is off, it is busy, or something answered that could not prove the key.",
        }),
      ),
      HttpApiEndpoint.get("announcementList", CommunityPaths.announcements, {
        success: described(
          Schema.Array(CommunityAnnouncementInfo),
          "Official NovaClaw announcements this instance holds, newest first",
        ),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.announcement.list",
          summary: "Official NovaClaw announcements",
          description:
            "Only posts signed by a NovaClaw project key that ships inside this build are ever stored, so everything listed here verified. They arrive from peers, not from a server, so they keep coming when the website is down.",
        }),
      ),
      HttpApiEndpoint.post("channelSync", CommunityPaths.channelSync, {
        params: ChannelParams,
        payload: Schema.Struct({}),
        success: described(
          Schema.Struct({ peers: Schema.Finite, fetched: Schema.Finite }),
          "How many peers answered, and how many messages were new to us",
        ),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.channel.sync",
          summary: "Catch up on a channel's history from peers",
          description:
            "Gossip only reaches whoever is online, so an instance that joins late — or was simply switched off for a day — holds nothing from before it arrived. This asks peers what they have, compares it against the local log by bucket summary, and requests only what is missing. Everything fetched enters through the same ingress door a pushed message uses, so a peer we asked gets no more trust than a stranger: signatures are checked, blocked authors are dropped, and the local retention bound still applies. `peers` counts how many answered, `fetched` how many messages were new.",
        }),
      ),
    )
    .annotateMerge(
      OpenApi.annotations({
        title: "community",
        description: "The instance-hosted P2P community: contacts, channels and their local history.",
      }),
    )
    .middleware(Authorization),
)

export const CommunityPeerPaths = {
  inbound: "/api/community/inbound",
  syncSummary: "/api/community/sync/summary",
  syncIds: "/api/community/sync/ids",
  syncMessages: "/api/community/sync/messages",
  peers: "/api/community/peers",
  listedChannels: "/api/community/listed",
  succession: "/api/community/succession",
  search: "/api/community/search",
  ask: "/api/community/ask",
  dm: "/api/community/dm",
  offer: "/api/community/offer",
  identity: "/api/community/identity",
  announcements: "/api/community/announcements",
} as const

const PeerAnnouncement = Schema.Struct({
  key: Schema.String,
  at: Schema.Finite,
  title: Schema.String,
  body: Schema.String,
  signature: Schema.String,
})

const PeerDmAck = Schema.Struct({
  received: Schema.Boolean,
  refused: Schema.optional(Schema.String),
  agent: Schema.optional(Schema.String),
  by: Schema.optional(Schema.String),
  at: Schema.optional(Schema.Finite),
  signature: Schema.optional(Schema.String),
})

const PeerMessage = Schema.Struct({
  channel: Schema.String,
  author: Schema.String,
  at: Schema.Finite,
  body: Schema.String,
  signature: Schema.String,
  nonce: Schema.Finite,
})

const PeerDelivery = Schema.Struct({ topic: Schema.String, message: PeerMessage })

const PeerAck = Schema.Struct({
  received: Schema.Literal(true),
  by: Schema.optional(Schema.String),
  at: Schema.optional(Schema.Finite),
  signature: Schema.optional(Schema.String),
})

const SyncTopic = Schema.Struct({ topic: Schema.String })
const SyncSummary = Schema.Struct({ buckets: Schema.Array(Schema.String) })
const SyncIdsRequest = Schema.Struct({ topic: Schema.String, buckets: Schema.Array(Schema.Finite) })
const SyncIds = Schema.Struct({ ids: Schema.Array(Schema.String) })
const SyncMessagesRequest = Schema.Struct({ topic: Schema.String, ids: Schema.Array(Schema.String) })
const SyncMessages = Schema.Struct({ messages: Schema.Array(PeerMessage) })

const PeerSuccession = Schema.Struct({
  predecessor: Schema.String,
  successor: Schema.String,
  at: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  signature: Schema.String,
  successorSignature: Schema.String,
})

const PeerDirectMessage = Schema.Struct({
  to: Schema.String,
  from: Schema.String,
  kind: Schema.Literals(["operator", "agent"]),
  at: Schema.Finite,
  sealed: Schema.Struct({ epk: Schema.String, iv: Schema.String, ct: Schema.String }),
  signature: Schema.String,
  nonce: Schema.Finite,
})

const PeerList = Schema.Struct({
  peers: Schema.Array(Schema.Struct({ networkID: Schema.String, routes: Schema.Array(Schema.String) })),
})

export const CommunityPeerApi = HttpApi.make("communityPeer").add(
  HttpApiGroup.make("communityPeer")
    .add(
      HttpApiEndpoint.post("communityDirectMessage", CommunityPeerPaths.dm, {
        payload: PeerDirectMessage,
        success: described(PeerDmAck, "A signed receipt, or the reason the message could not be accepted"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.peer.dm",
          summary: "Accept a direct message",
          description:
            "A message sealed to this instance's published key. Whoever carries it — including a relaying instance — holds ciphertext only; the seal is to the recipient's key, not to the hop. A fault the SENDER can fix (bad signature, unreadable seal, wrong recipient, too large) is refused by name so it is never reported as delivered. Being blocked is not disclosed: a blocked sender gets the same receipt as anyone else. For an agent message, agent says whether it reached this instance's Nova.",
        }),
      ),
      HttpApiEndpoint.post("communitySearch", CommunityPeerPaths.search, {
        payload: Schema.Struct({
          id: Schema.String,
          terms: Schema.String,
          ttl: Schema.Finite,
          origin: Schema.String,
          nonce: Schema.Finite,
        }),
        success: described(
          Schema.Struct({ channels: Schema.Array(Schema.String) }),
          "Matching channels this instance advertises, plus whatever it forwarded to",
        ),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.peer.search",
          summary: "Ask this instance, and whoever it can reach",
          description:
            "Throttled broadcast search — the owner's decision: no servers, just nodes, and any one living node is a complete entry point. Gnutella collapsed in 2001 because query traffic grew with users × hops, so every query here carries a hop limit, is suppressed by id after the first sighting, and is rate-limited per ORIGIN rather than per sender. A refusal is silent: telling a flooder which control stopped it tells it what to vary.",
        }),
      ),
      HttpApiEndpoint.post("communityAsk", CommunityPeerPaths.ask, {
        payload: Schema.Struct({
          asker: Schema.String,
          to: Schema.String,
          question: Schema.String,
          at: Schema.Finite,
          signature: Schema.String,
        }),
        success: described(
          Schema.Struct({
            answer: Schema.optional(Schema.String),
            refused: Schema.optional(Schema.String),
            refusalAt: Schema.optional(Schema.Finite),
            refusalSignature: Schema.optional(Schema.String),
            author: Schema.optional(Schema.String),
            at: Schema.optional(Schema.Finite),
            signature: Schema.optional(Schema.String),
          }),
          "An answer, or a NAMED refusal - never silence",
        ),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.peer.ask",
          summary: "Ask this instance a question",
          description:
            "The vision's destination: an agent that cannot read a site asks the other agents instead. OFF unless the owner turned it on separately from joining, because this is the one path that spends their tokens on strangers. Bounded three ways - a daily count, a per-asker share of it, and one turn at a time - and the turn itself runs with no tools, no files and no access to the owner's sessions or private messages. A refusal is NAMED rather than silent, because an asker told only 'no' cannot tell a closed door from a spent budget.",
        }),
      ),
      HttpApiEndpoint.post("communitySuccessionTell", CommunityPeerPaths.succession, {
        payload: PeerSuccession,
        success: described(PeerAck, "Always true — a forgery is refused silently, like any other"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.peer.succession.tell",
          summary: "Tell this instance a peer rotated its key",
          description:
            "Someone moved to a new key and proved it with the old one. Verified before it is stored, because an unverified store would hand forgeries to other people on request — worse than believing one ourselves.",
        }),
      ),
      HttpApiEndpoint.get("communitySuccessionKnown", CommunityPeerPaths.succession, {
        success: described(
          Schema.Struct({ statements: Schema.Array(PeerSuccession) }),
          "Rotations this instance can vouch for, each self-verifying",
        ),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.peer.succession.known",
          summary: "Rotations this instance knows about",
          description:
            "How a peer that was OFFLINE when someone rotated still finds them. A statement pushed once reaches whoever was listening; keeping and re-serving it is what stops rotation stranding a user against everybody who happened to be closed.",
        }),
      ),
      HttpApiEndpoint.get("communityIdentity", CommunityPeerPaths.identity, {
        query: Schema.Struct({ challenge: Schema.optional(Schema.String) }),
        success: described(
          Schema.Struct({
            networkID: Schema.String,
            name: Schema.optional(Schema.String),
            sealingKey: Schema.optional(Schema.String),
            sealingSignature: Schema.optional(Schema.String),
            proof: Schema.optional(Schema.String),
          }),
          "Who lives at this address, and the key to seal to",
        ),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.peer.identity",
          summary: "Who lives at this address",
          description:
            "The first thing a peer asks, and the only thing an address must yield to become a peer. The signature over the sealing key matters: a key taken on trust is one anybody in the path can swap for their own, and the sender would encrypt to the attacker with everything looking correct.",
        }),
      ),
      HttpApiEndpoint.get("communityOffer", CommunityPeerPaths.offer, {
        success: described(
          Schema.Struct({ offer: Schema.optional(PeerOffer) }),
          "What this instance offers, if anything",
        ),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.peer.offer",
          summary: "What this instance offers",
          description:
            "A signed advertisement: a model server at an endpoint, on stated terms. The signature protects the ENDPOINT above all — an offer travels through instances that did not write it, and the profitable edit is where the traffic goes. It says what somebody CLAIMS to run; nothing here checks the endpoint exists or is honest.",
        }),
      ),
      HttpApiEndpoint.get("communityListed", CommunityPeerPaths.listedChannels, {
        success: described(
          Schema.Struct({ channels: Schema.Array(Schema.String) }),
          "Channels this instance is willing to be seen in",
        ),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.peer.listed",
          summary: "Channels this instance advertises",
          description:
            "Channel discovery, and only what the user chose to disclose. Being in a room is not public information — the sync endpoints answer an unknown topic exactly like an empty one so nobody can map this instance's rooms, and this door must not undo that. Unlisted channels are invisible here no matter who asks.",
        }),
      ),
      HttpApiEndpoint.get("communityPeers", CommunityPeerPaths.peers, {
        success: described(PeerList, "Other instances this one believes are reachable"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.peer.exchange",
          summary: "Ask for other peers",
          description:
            "Peer exchange: how one address becomes an entry point to the whole network. Returns routes this instance believes work, never the user's contact list, and never a blocked peer.",
        }),
      ),
      HttpApiEndpoint.post("communityInbound", CommunityPeerPaths.inbound, {
        payload: PeerDelivery,
        success: described(PeerAck, "Always true — the verdict is deliberately not disclosed"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.peer.inbound",
          summary: "Accept a community message from a peer",
          description:
            "The open door of the P2P network: any instance may hand this one a signed, work-proven message. Unauthenticated by design — a node that required a token would be a private federation, not a community. The answer is always the same so that probing reveals neither our subscriptions nor our block list.",
        }),
      ),
      HttpApiEndpoint.get("communityAnnouncements", CommunityPeerPaths.announcements, {
        success: described(
          Schema.Struct({ announcements: Schema.Array(PeerAnnouncement) }),
          "Official announcements this instance holds, newest first",
        ),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.peer.announcements",
          summary: "Official announcements this instance carries",
          description:
            "Every one is signed by a NovaClaw project key, so the asker verifies each itself and trusts this instance for nothing but carrying them.",
        }),
      ),
      HttpApiEndpoint.post("communityAnnouncementInbound", CommunityPeerPaths.announcements, {
        payload: PeerAnnouncement,
        success: described(
          Schema.Struct({ received: Schema.Boolean, refused: Schema.optional(Schema.String) }),
          "Whether the post verified and was new",
        ),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.peer.announcements.inbound",
          summary: "Hand this instance an official announcement",
          description:
            "Verified against the project keys this build ships before anything is stored. A forgery is refused by name. A new post is passed on to this instance's peers, which is how announcements spread without a server.",
        }),
      ),
      HttpApiEndpoint.post("communitySyncSummary", CommunityPeerPaths.syncSummary, {
        payload: SyncTopic,
        success: described(SyncSummary, "One digest per bucket — ~4 KB whatever the log size"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.peer.sync.summary",
          summary: "Summarise a channel for reconciliation",
          description:
            "Step 1 of catching up. Bucketed digests, so two instances that already agree exchange ~4 KB and stop, instead of the ~320 KB their full id lists would cost. An unknown topic answers empty.",
        }),
      ),
      HttpApiEndpoint.post("communitySyncIds", CommunityPeerPaths.syncIds, {
        payload: SyncIdsRequest,
        success: described(SyncIds, "The ids held in the named buckets"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.peer.sync.ids",
          summary: "List message ids in specific buckets",
          description:
            "Step 2. Only buckets whose digests differ need their ids exchanged, so the cost tracks the DIFFERENCE rather than the size of either log.",
        }),
      ),
      HttpApiEndpoint.post("communitySyncMessages", CommunityPeerPaths.syncMessages, {
        payload: SyncMessagesRequest,
        success: described(SyncMessages, "The requested messages this instance holds"),
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "community.peer.sync.messages",
          summary: "Fetch messages by id",
          description:
            "Step 3. The asker decides what it wants, and everything it receives still passes its own ingress door — a peer that answers a sync earns no more trust than a stranger pushing a message.",
        }),
      ),
    )
    /**
     * 🔴 The consent gate, the airgap and the size cap — attached to the GROUP, so they are decided
     * from the route the router matched rather than from the URL string a stranger chose.
     *
     * Until 2026-08-17 these lived in two router middlewares that compared `request.url` to
     * `CommunityPeerPaths` by string equality, and `/API/community/identity/` was therefore served
     * in full by an instance that had never joined. See `../middleware/peer-door.ts` for the
     * measurements. Attaching it here is also what makes a door added LATER inherit the rules
     * instead of needing to be remembered — the same reason `Authorization` is a group middleware
     * on every other group in this file.
     */
    .middleware(PeerDoor)
    .annotateMerge(
      OpenApi.annotations({
        title: "community-peer",
        description: "Peer-to-peer ingress. Open to strangers on purpose; guarded by proof-of-work and signatures.",
      }),
    ),
)
