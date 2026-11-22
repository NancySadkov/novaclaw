import { ButtonV2 } from "@novaclaw/ui/v2/button-v2"
import { TextInputV2 } from "@novaclaw/ui/v2/text-input-v2"
import { For, Match, Show, Switch, createEffect, createMemo, createSignal, type Component } from "solid-js"
import { CommunityAddress } from "@novaclaw/core/community/address"
import { useDialog } from "@novaclaw/ui/context/dialog"
import { useGlobal } from "@/context/global"
import { useLanguage } from "@/context/language"
import { useServerSync } from "@/context/server-sync"
import { useServer } from "@/context/server"
import {
  communityAddContact,
  communityChannelHistory,
  communityChannelSync,
  communityChannels,
  communityArchivedChannels,
  communityDiscover,
  communityDoorman,
  communityOffers,
  communityParticipation,
  communitySetParticipation,
  communityFilters,
  communityAddFilter,
  communityRemoveFilter,
  communityMyOffer,
  communityPublishOffer,
  communityWithdrawOffer,
  communityConversations,
  communityDirectHistory,
  communitySendDirect,
  communityListChannel,
  communityNearbyChannels,
  communityContacts,
  communityJoinChannel,
  communityLeaveChannel,
  communityMuteChannel,
  communityPost,
  communityForgetContact,
  communitySetBlocked,
  communityTransportState,
  communityInstances,
} from "@/utils/community-api"
import { instanceIdentity } from "@/utils/identity-api"
import { createSettledResource } from "@/utils/settled-resource"
import { createListState } from "@/utils/list-state"
import { SwarmAnnouncements, SwarmInstances, SwarmSelf } from "./swarm-instances"

const DEFAULT_CHANNEL = "#NovaClaw"

const Unreadable: Component<{ readonly what: string; readonly retry?: () => void }> = (props) => (
  <div class="flex flex-wrap items-center gap-2" data-slot="community-unreadable">
    <span class="text-[11px] leading-snug text-v2-state-fg-danger">
      Could not read {props.what} from this instance — which is not the same as having none.
    </span>
    <Show when={props.retry}>
      <ButtonV2 variant="ghost" size="small" onClick={() => props.retry?.()}>
        Try again
      </ButtonV2>
    </Show>
  </div>
)

export const CommunityNetwork: Component = () => {
  const server = useServer()
  const language = useLanguage()
  const global = useGlobal()
  const connection = createMemo(() => server.current ?? global.servers.list()[0])
  const dialog = useDialog()
  const sync = useServerSync()
  const serverCtx = createMemo(() => {
    const current = server.current
    return current ? global.ensureServerCtx(current) : undefined
  })
  const activeSync = () => serverCtx()?.sync ?? sync()
  const scratchDir = createMemo(() => (activeSync().data.path as { scratchDir?: string } | undefined)?.scratchDir)

  const [identity] = createSettledResource(connection, (value) => instanceIdentity(value.http))
  const [contacts, contactActions] = createSettledResource(connection, (value) => communityContacts(value.http))
  const [channels, channelActions] = createSettledResource(connection, (value) => communityChannels(value.http))
  const [archived, archivedActions] = createSettledResource(connection, (value) =>
    communityArchivedChannels(value.http),
  )
  const [nearby, nearbyActions] = createSettledResource(connection, (value) => communityNearbyChannels(value.http))

  const [talkingTo, setTalkingTo] = createSignal("")
  const [conversations, conversationActions] = createSettledResource(connection, (value) =>
    communityConversations(value.http),
  )
  const [dms, dmActions] = createSettledResource(
    () => {
      const value = connection()
      const peer = talkingTo()
      return value === undefined || peer === "" ? undefined : ([value, peer] as const)
    },
    ([value, peer]) => communityDirectHistory(value.http, peer),
  )
  const [offers, offerActions] = createSettledResource(connection, (value) => communityOffers(value.http))
  const [participation, participationActions] = createSettledResource(connection, (value) =>
    communityParticipation(value.http),
  )
  const [switching, setSwitching] = createSignal(false)
  const [publishing, setPublishing] = createSignal("")

  const setParticipation = async (value: {
    consented?: boolean
    enabled?: boolean
    answers?: { enabled?: boolean; perDay?: number }
    announce?: string
  }) => {
    const current = connection()
    if (!current) return
    setSwitching(true)
    try {
      await communitySetParticipation(current.http, value)
      await participationActions.refetch()
      void transportActions.refetch()
    } finally {
      setSwitching(false)
    }
  }

  const [announceProblem, setAnnounceProblem] = createSignal("")

  const publishAddress = async () => {
    const typed = publishing().trim()
    if (!CommunityAddress.isAnnounceable(typed)) {
      setAnnounceProblem(language.t("community.announce.malformed"))
      return
    }
    setAnnounceProblem("")
    await setParticipation({ announce: typed })
  }

  const [myOffer, myOfferActions] = createSettledResource(connection, (value) => communityMyOffer(value.http))
  const [offerEndpoint, setOfferEndpoint] = createSignal("")
  const [offerModels, setOfferModels] = createSignal("")
  const [offerPrice, setOfferPrice] = createSignal("")
  const [offerPayTo, setOfferPayTo] = createSignal("")
  const [offerNote, setOfferNote] = createSignal("")

  const useOffer = (endpoint: string) => {
    const current = connection()
    const directory = scratchDir()
    if (!current || !directory) {
      setOfferNote(language.t("community.offers.needProject"))
      return
    }
    void import("@/components/settings-v2/dialog-new-model").then((module) => {
      dialog.show(() => (
        <module.DialogNewModel http={current.http} directory={directory} initialEndpoint={endpoint} />
      ))
    })
  }

  const publishOffer = async () => {
    const current = connection()
    const endpoint = offerEndpoint().trim()
    if (!current || !endpoint) return
    setOfferNote("")
    try {
      await communityPublishOffer(current.http, {
        endpoint,
        models: offerModels()
          .split(",")
          .map((name) => name.trim())
          .filter((name) => name !== ""),
        price: offerPrice().trim() === "" ? "free" : offerPrice().trim(),
        payTo: offerPayTo().trim(),
      })
      setOfferNote(language.t("community.offers.offered"))
      await Promise.all([offerActions.refetch(), myOfferActions.refetch()])
    } catch (error) {
      setOfferNote(error instanceof Error ? error.message : String(error))
    }
  }

  const withdrawOffer = async () => {
    const current = connection()
    if (!current) return
    await communityWithdrawOffer(current.http)
    setOfferNote(language.t("community.offers.withdrawn"))
    await Promise.all([offerActions.refetch(), myOfferActions.refetch()])
  }

  const [filters, filterActions] = createSettledResource(connection, (value) => communityFilters(value.http))
  const [filterDraft, setFilterDraft] = createSignal("")

  const addFilter = async () => {
    const current = connection()
    const pattern = filterDraft().trim()
    if (!current || !pattern) return
    await communityAddFilter(current.http, pattern)
    setFilterDraft("")
    await Promise.all([filterActions.refetch(), historyActions.refetch()])
  }

  const removeFilter = async (pattern: string) => {
    const current = connection()
    if (!current) return
    await communityRemoveFilter(current.http, pattern)
    await Promise.all([filterActions.refetch(), historyActions.refetch()])
  }

  const [dmDraft, setDmDraft] = createSignal("")
  const [dmNote, setDmNote] = createSignal("")

  const sendDirect = async () => {
    const current = connection()
    const peer = talkingTo()
    const body = dmDraft().trim()
    if (!current || peer === "" || !body) return
    setDmNote("")
    try {
      const result = await communitySendDirect(current.http, peer, body)
      setDmDraft("")
      setDmNote(
        result.sent
          ? "Delivered — their instance signed a receipt."
          : `Not delivered: ${result.detail ?? result.reason ?? "unknown reason"} Your copy is kept here.`,
      )
      await Promise.all([dmActions.refetch(), conversationActions.refetch()])
    } catch (error) {
      setDmNote(error instanceof Error ? error.message : String(error))
    }
  }

  const [selected, setSelected] = createSignal("")
  const channel = createMemo(() => {
    const joined = channels() ?? []
    const wanted = selected()
    if (wanted !== "" && joined.some((entry) => entry.name === wanted)) return wanted
    return joined[0]?.name ?? DEFAULT_CHANNEL
  })

  const [history, historyActions] = createSettledResource(
    () => {
      const value = connection()
      return value === undefined ? undefined : ([value, channel()] as const)
    },
    ([value, name]) => communityChannelHistory(value.http, name),
  )
  const pageRead = createMemo(() => (history()?.messages?.length ?? 0) + (history()?.hidden ?? 0))

  createEffect(() => {
    const value = connection()
    const name = channel()
    if (value === undefined) return
    void communityChannelSync(value.http, name)
      .then((result) => {
        if (result.fetched > 0) historyActions.refetch()
      })
      .catch(() => {
        // A failed catch-up is not an error the user needs: the local log is already on screen.
      })
  })

  const [transport, transportActions] = createSettledResource(connection, (value) =>
    communityTransportState(value.http),
  )

  const roomKey = (name: string) => name.trim().toLowerCase().replace(/^#/, "")
  const isOfficial = (name: string) => roomKey(name) === roomKey(DEFAULT_CHANNEL)
  let room: HTMLDivElement | undefined
  const [postsVersion, setPostsVersion] = createSignal(0)
  const [landing, setLanding] = createSignal(false)

  createEffect(() => {
    const current = connection()
    const state = participation()
    if (!current || !state?.participating || state.welcomed || landing()) return
    setLanding(true)
    void (async () => {
      try {
        await communityJoinChannel(current.http, DEFAULT_CHANNEL)
        setSelected(DEFAULT_CHANNEL)
        await channelActions.refetch()
        queueMicrotask(() => room?.scrollIntoView({ block: "start" }))
        await communitySetParticipation(current.http, { welcomed: true })
        await communityDiscover(current.http).catch(() => undefined)
        setPostsVersion(postsVersion() + 1)
        void transportActions.refetch()
        await historyActions.refetch()
      } catch {
        setLanding(false)
      }
    })()
  })

  const contactListing = createListState(contacts)
  const channelListing = createListState(channels)
  const offerListing = createListState(offers)
  const filterListing = createListState(filters)
  const conversationListing = createListState(conversations)

  const status = createMemo(() => {
    const state = transport()
    if (transport.failed) return "Could not check the connection."
    if (state === undefined) return language.t("community.status.checking")
    if (state.kind === "online")
      return language.plural("community.status.ready", state.peers)
    if (state.kind === "connecting") return language.t("community.status.connecting")
    if (state.reason === "airgap") return language.t("community.status.airgap")
    return language.t("community.status.noPeers")
  })

  const [instances] = createSettledResource(
    () => {
      const value = connection()
      return value === undefined ? undefined : ([value, talkingTo()] as const)
    },
    ([value]) => communityInstances(value.http),
  )

  const nameFor = createMemo(() => {
    const byKey = new Map<string, string | undefined>()
    for (const instance of instances() ?? []) if (instance.name !== undefined) byKey.set(instance.networkID, instance.name)
    for (const contact of contacts() ?? []) {
      if (contact.petname === undefined) continue
      byKey.set(contact.networkID, contact.petname)
      for (const former of contact.formerIDs ?? []) byKey.set(former, contact.petname)
    }
    const self = identity()?.networkID
    return (author: string) => {
      if (self !== undefined && author === self) return "You"
      const petname = byKey.get(author)
      if (petname) return petname
      return author.startsWith("nid_") ? `${author.slice(0, 12)}…` : author
    }
  })

  const emptyReason = createMemo(() => {
    const state = transport()
    if (transport.failed)
      return (
        "This instance did not say whether its network is running, so there is no reason to give" +
        " for an empty room."
      )
    if (state?.kind === "online") return language.t("community.empty.online")
    if (state?.kind === "off" && state.reason === "airgap")
      return language.t("community.empty.airgap")
    if (state?.kind === "off" && state.reason === "not-joined")
      return language.t("community.empty.notJoined")
    return language.t("community.empty.noPeers")
  })

  const [draft, setDraft] = createSignal("")
  const [sendNote, setSendNote] = createSignal("")
  const [adding, setAdding] = createSignal("")
  const [addingName, setAddingName] = createSignal("")
  const [problem, setProblem] = createSignal("")
  const [busy, setBusy] = createSignal(false)

  const add = async () => {
    const current = connection()
    const key = adding().trim()
    if (!current || !key) return
    setBusy(true)
    setProblem("")
    try {
      await communityAddContact(current.http, {
        networkID: key,
        ...(addingName().trim() === "" ? {} : { petname: addingName().trim() }),
      })
      await communityJoinChannel(current.http, DEFAULT_CHANNEL)
      setAdding("")
      setAddingName("")
      await contactActions.refetch()
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const forget = async (networkID: string) => {
    const current = connection()
    if (!current) return
    await communityForgetContact(current.http, networkID)
    await contactActions.refetch()
  }

  const toggleBlock = async (networkID: string, blocked: boolean) => {
    const current = connection()
    if (!current) return
    await communitySetBlocked(current.http, networkID, blocked)
    await contactActions.refetch()
  }

  const [joining, setJoining] = createSignal("")
  const [finding, setFinding] = createSignal(false)
  const [found, setFound] = createSignal("")

  const find = async () => {
    const current = connection()
    if (!current) return
    setFinding(true)
    setFound("")
    try {
      const typed = adding().trim()
      const result = await communityDiscover(current.http, typed === "" ? undefined : [typed])
      if (result.refused !== undefined && result.refused.length > 0) {
        setFound(
          result.refused.includes("airgap")
            ? language.t("community.find.refusedAirgap")
            : language.t("community.find.refusedOff"),
        )
        return
      }
      setFound(
        result.peers > 0
          ? language.plural("community.find.reachable", result.peers) +
              (result.learned > 0 ? language.t("community.find.newlyDiscovered", { count: result.learned }) : "")
          : !result.seedsAsked
            ? language.t("community.find.noSeeds")
            : result.seedsFound === 0
              ? language.t("community.find.seedsEmpty")
              : language.plural("community.find.seedsTried", result.seedsFound),
      )
      setPostsVersion(postsVersion() + 1)
      await Promise.all([
        contactActions.refetch(),
        nearbyActions.refetch(),
        participationActions.refetch(),
        transportActions.refetch(),
        historyActions.refetch(),
      ])
    } catch (error) {
      setFound(error instanceof Error ? error.message : String(error))
    } finally {
      setFinding(false)
    }
  }

  const [rating, setRating] = createSignal<string | undefined>(undefined)

  const rate = async (networkID: string, level: number) => {
    const current = connection()
    if (!current) return
    await communityAddContact(current.http, { networkID, trust: level })
    setRating(undefined)
    await contactActions.refetch()
  }

  const [trust, setTrust] = createSignal(0)
  const [doormanNote, setDoormanNote] = createSignal("")
  const [naming, setNaming] = createSignal(false)

  const nameDoorman = async () => {
    const current = connection()
    const address = adding().trim()
    if (!current || address === "" || trust() === 0) return
    setNaming(true)
    setDoormanNote("")
    try {
      const named = adding().trim()
      const petname = addingName().trim()
      const result = await communityDoorman(current.http, {
        address: named,
        trust: trust(),
        ...(petname === "" ? {} : { petname }),
      })
      setDoormanNote(
        result.found
          ? language.t("community.doorman.added", { trust: trust() })
          :
            language.t("community.contacts.nothingAnswered"),
      )
      if (result.found) {
        setAdding("")
        setAddingName("")
        setTrust(0)
        await Promise.all([contactActions.refetch(), nearbyActions.refetch()])
      }
    } catch (error) {
      setDoormanNote(error instanceof Error ? error.message : String(error))
    } finally {
      setNaming(false)
    }
  }

  const join = async () => {
    const current = connection()
    const name = joining().trim()
    if (!current || !name) return
    setProblem("")
    try {
      await communityJoinChannel(current.http, name)
      setJoining("")
      await Promise.all([channelActions.refetch(), archivedActions.refetch(), nearbyActions.refetch()])
      setSelected(name)
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
    }
  }

  const rejoin = async (name: string) => {
    const current = connection()
    if (!current) return
    await communityJoinChannel(current.http, name)
    await Promise.all([channelActions.refetch(), archivedActions.refetch()])
    setSelected(name)
  }

  const leave = async (name: string) => {
    const current = connection()
    if (!current) return
    await communityLeaveChannel(current.http, name)
    await Promise.all([channelActions.refetch(), archivedActions.refetch(), historyActions.refetch()])
  }

  const setListed = async (name: string, listed: boolean) => {
    const current = connection()
    if (!current) return
    await communityListChannel(current.http, name, listed)
    await channelActions.refetch()
  }

  const mute = async (name: string, muted: boolean) => {
    const current = connection()
    if (!current) return
    await communityMuteChannel(current.http, name, muted)
    await channelActions.refetch()
  }

  const say = async () => {
    const current = connection()
    const body = draft().trim()
    if (!current || !body) return
    setSendNote("")
    try {
      await communityJoinChannel(current.http, channel())
      const result = await communityPost(current.http, channel(), body)
      setDraft("")
      setSendNote(
        result.delivered
          ? "Sent."
          : language.t("community.channels.savedLocally"),
      )
      await historyActions.refetch()
    } catch (error) {
      setSendNote(error instanceof Error ? error.message : String(error))
    }
  }

  const refusals = () => participation()?.refusals ?? []
  const neverAsked = () => refusals().includes("never_consented")
  const switchedOff = () => refusals().includes("switched_off")

  const notJoined = () => (

      <section class="flex flex-col gap-3" data-slot="community-network">
        <div class="flex flex-col gap-1">
          <span class="text-sm font-medium text-v2-text-text-base">{language.t("community.title")}</span>
          <Show when={neverAsked()}>
            <span class="text-[12px] leading-snug text-v2-text-text-muted">{language.t("community.consent.intro")}</span>
            {/* Stated plainly and without euphemism. Both are consequences of the architecture, not
                defects in it, and a person cannot consent to what they were not told. */}
            <ul class="mt-2 flex flex-col gap-2">
              <li class="text-[12px] leading-snug text-v2-text-text-base">
                <b>{language.t("community.consent.moderation.title")}</b> {language.t("community.consent.moderation.body")}
              </li>
              <li class="text-[12px] leading-snug text-v2-text-text-base">
                <b>{language.t("community.consent.ip.title")}</b> {language.t("community.consent.ip.body")}
              </li>
              <li class="text-[12px] leading-snug text-v2-text-text-base">
                <b>{language.t("community.consent.notes.title")}</b> {language.t("community.consent.notes.body")}
              </li>
            </ul>
            <span class="mt-2 text-[11px] leading-snug text-v2-text-text-muted">
              {language.t("community.consent.reversible")}
            </span>
            <div class="mt-2 flex flex-wrap items-center gap-2">
              <ButtonV2
                appearance="base"
                disabled={switching()}
                onClick={() => void setParticipation({ consented: true })}
              >
                {language.t("community.consent.accept")}
              </ButtonV2>
            </div>
          </Show>

          <Show when={switchedOff()}>
            <span class="text-[12px] leading-snug text-v2-text-text-muted">{language.t("community.off.body")}</span>
            <div class="mt-2 flex flex-wrap items-center gap-2">
              <ButtonV2 appearance="base" disabled={switching()} onClick={() => void setParticipation({ enabled: true })}>
                {language.t("community.off.turnOn")}
              </ButtonV2>
            </div>
          </Show>

          <Show when={refusals().includes("airgap")}>
            {/* ⚠️ No community control offered: the airgap is a machine-level decision that overrides
                this one, so a switch here would do nothing and reading it as broken would be fair. */}
            <span class="text-[12px] leading-snug text-v2-text-text-muted">{language.t("community.airgap.body")}</span>
          </Show>
        </div>
      </section>
  )

  return (
    <Switch fallback={notJoined()}>
    <Match when={participation.failed}>
      <section class="flex flex-col gap-3" data-slot="community-network-unreadable">
        <div class="flex flex-col gap-1">
          <span class="text-sm font-medium text-v2-text-text-base">{language.t("community.title")}</span>
          <span class="text-[12px] leading-snug text-v2-state-fg-danger">
            This instance did not answer when asked whether it has joined the Swarm, so nothing here can
            describe it. Nothing has been joined, switched on, or announced on your behalf.
          </span>
          <span class="mt-1 text-[11px] leading-snug text-v2-text-text-muted">
            An instance older than this app does not have these endpoints at all, which is the usual reason.
          </span>
          <div class="mt-2 flex flex-wrap items-center gap-2">
            <ButtonV2 appearance="base" onClick={() => void participationActions.refetch()}>
              Try again
            </ButtonV2>
          </div>
        </div>
      </section>
    </Match>
    <Match when={participation.loading || participation.idle}>
      <section class="flex flex-col gap-3" data-slot="community-network-checking">
        <div class="flex flex-col gap-1">
          <span class="text-sm font-medium text-v2-text-text-base">{language.t("community.title")}</span>
          <span class="text-[12px] leading-snug text-v2-text-text-muted">
            Checking whether this instance has joined…
          </span>
        </div>
      </section>
    </Match>
    <Match when={participation()?.participating}>
    {/* ⚠️ Its OWN slot. The not-joined screen is also `data-slot="community-network"`, so the two
        opposite answers were indistinguishable to anything selecting on the panel — including a
        test asserting this instance is not being described as a member. */}
    <section class="flex flex-col gap-3" data-slot="community-network-joined">
      <div class="flex flex-col gap-1">
        <span class="text-sm font-medium text-v2-text-text-base">{language.t("community.title")}</span>
        <span class="text-[12px] leading-snug text-v2-text-text-muted">
          {/* ⚠️ Says "nobody ELSE". The line read "nobody who can switch it off" until a Turn off
              button appeared two elements below it — a promise the screen itself contradicted. The
              claim worth making is about who CANNOT: no company, no operator, no one but the person
              reading this. */}
          Runs between NovaClaw instances — no company in the middle, and nobody but you who can switch it
          off.
        </span>
        <div class="mt-1 flex flex-wrap items-center gap-2">
          {/* A dot, not a warning triangle: not being connected yet is the ORDINARY state of a fresh
              install, and dressing it as an error would teach people to distrust a working screen. */}
          <span
            class="size-1.5 shrink-0 rounded-full"
            classList={{
              "bg-v2-text-text-muted": transport()?.kind !== "online",
              "bg-emerald-400": transport()?.kind === "online",
            }}
          />
          <span class="text-[11px] text-v2-text-text-muted">{status()}</span>
          {/* 🔴 The way back out, beside the state it turns off rather than buried in a settings
              page: a person who joined and then wants to stop should not have to find where. Consent
              is NOT withdrawn by this — turning it off is reversible without being warned again. */}
          <ButtonV2
            appearance="ghost"
            class="ml-auto text-[11px]"
            disabled={switching()}
            onClick={() => void setParticipation({ enabled: false })}
          >
            {language.t("community.turnOff")}
          </ButtonV2>
        </div>
      </div>

      <div class="flex flex-col gap-1 rounded-xl bg-v2-background-bg-layer-02 px-3 py-3">
        <span class="text-[12px] font-medium text-v2-text-text-base">{language.t("community.key.title")}</span>
        {/* Selectable, because the only thing a user does with this is hand it to someone. */}
        {/* ⚠️ The ellipsis is a LOADING mark and nothing else. A failed identity read left it on
            screen for ever, so the one value a person is here to copy looked like it was still on
            its way — and there is no wrong-but-harmless version of this field, because whatever
            they copy out of it is what a peer will use to reach them. */}
        <Show
          when={!identity.failed}
          fallback={
            <span class="text-[11px] leading-snug text-v2-state-fg-danger" data-slot="community-key-unreadable">
              Could not read this instance's key. Do not hand out anything from this box until it loads.
            </span>
          }
        >
          <span class="select-text break-all font-mono text-[11px] text-v2-text-text-muted">
            {identity()?.networkID ?? "…"}
          </span>
        </Show>
        <span class="text-[11px] leading-snug text-v2-text-text-muted">
          {language.t("community.key.explain")}
        </span>
        <SwarmSelf />
      </div>

      <SwarmInstances onMessage={(networkID) => setTalkingTo(networkID)} />

      <div class="flex flex-col gap-2">
        {/* 🔴 The count is only printed when it was ANSWERED. "People you know (0)" over a failed
            read is the headline lie of this panel: a number is the most believed thing on a screen,
            and this one was computed from `?? []`. */}
        <span class="text-[12px] font-medium text-v2-text-text-base">
          People you know
          <Show when={contactListing().kind === "loaded" || contactListing().kind === "empty"}>
            {` (${contacts()?.length ?? 0})`}
          </Show>
        </span>
        <Show
          when={contactListing().kind === "loaded"}
          fallback={
            <Switch>
              <Match when={contactListing().kind === "failed"}>
                <Unreadable what="the people you know" retry={() => void contactActions.refetch()} />
              </Match>
              <Match when={contactListing().kind === "empty"}>
                <span class="text-[11px] leading-snug text-v2-text-text-muted">
                  {language.t("community.contacts.empty")}
                </span>
              </Match>
            </Switch>
          }
        >
          <For each={contacts() ?? []}>
            {(contact) => (
              <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-v2-background-bg-layer-02 px-3 py-2">
                <span class="min-w-0 truncate text-[12px] text-v2-text-text-base">
                  {contact.petname ?? contact.networkID}
                </span>
                <div class="flex flex-wrap items-center gap-2">
                  {/* 🔴 The user's own rating, shown back to them — it was write-only until now.
                      A declaration you cannot see is one you cannot check, and these ratings are the
                      ladder: which of these people this instance weighs a stranger's word by. */}
                  <Show
                    when={rating() === contact.networkID}
                    fallback={
                      <ButtonV2 variant="ghost" size="small" onClick={() => setRating(contact.networkID)}>
                        {contact.trust === undefined ? "Rate trust" : language.t("community.contacts.trusted", { trust: contact.trust })}
                      </ButtonV2>
                    }
                  >
                    {/* ⚠️ The same 1..5 the doorman row uses. One scale, one meaning — a second
                        control with a different range would be a second answer to "how far". */}
                    <For each={[1, 2, 3, 4, 5]}>
                      {(level) => (
                        <ButtonV2
                          variant={contact.trust === level ? "neutral" : "ghost"}
                          size="small"
                          onClick={() => void rate(contact.networkID, level)}
                        >
                          {level}
                        </ButtonV2>
                      )}
                    </For>
                  </Show>
                  <span class="text-[11px] text-v2-text-text-muted">
                    {contact.blocked ? "blocked" : contact.routes.length > 0 ? "known address" : "no address yet"}
                  </span>
                  {/* ⚠️ Starting a conversation belongs HERE, on the person. The DM list can only show
                      conversations that already exist, so without this the feature is reachable only
                      by someone who has already been written to — which is nobody, on a fresh
                      install. */}
                  <Show when={!contact.blocked}>
                    <ButtonV2 variant="ghost" size="small" onClick={() => setTalkingTo(contact.networkID)}>
                      {language.t("community.contacts.message")}
                    </ButtonV2>
                  </Show>
                  {/* The only power a user has here, so it belongs on the row rather than behind a
                      menu — and it acts at ingress, not as a display filter. */}
                  <ButtonV2
                    variant="ghost"
                    size="small"
                    onClick={() => void toggleBlock(contact.networkID, !contact.blocked)}
                  >
                    {contact.blocked ? "Unblock" : "Block"}
                  </ButtonV2>
                  {/* A wrong key pasted once must not be permanent — with no registry there is no
                      support desk to undo it for you. */}
                  <ButtonV2 variant="ghost" size="small" onClick={() => void forget(contact.networkID)}>
                    {language.t("community.contacts.forget")}
                  </ButtonV2>
                </div>
              </div>
            )}
          </For>
        </Show>
        {/*
          🔴 Say what blocking DOES, shown only once somebody is blocked so it is never ambient noise.
          Both halves are things a user gets wrong, and the second is the one that surprises people:

          · it drops their messages at ARRIVAL, so unblocking cannot bring back what was refused —
            the right way round, and the reason it is not a display filter;
          · it does NOT hide this instance from them. Their address stays usable and this instance
            may still ask theirs for public room history. The IP a direct connection reveals is the
            cost accepted when JOINING (AGENTS.md), not something a per-person control withdraws —
            so a person who reads "Block" as "they can no longer see me" is reading in a promise
            nothing here makes.
        */}
        <Show when={(contacts() ?? []).some((entry) => entry.blocked)}>
          <span class="text-[11px] leading-snug text-v2-text-text-muted">
            Blocking drops their messages as they arrive — nothing is stored, so unblocking will not
            bring back what was refused. It does not hide you from them: joining the community is what
            exposes your address, and that stays true for everyone you have met.
          </span>
        </Show>
        <div class="flex flex-wrap items-center gap-2">
          {/* 🔴 ONE BOX, THREE READERS, and the placeholder named only one of them (review 1.15).
              It said "Paste a key (nid_…)" while Find and "Add as doorman" both send the contents as
              an ADDRESS — so following the placeholder produced "Nothing answered there. Check the
              address" about a key the user had pasted exactly as instructed.

              ⚠️ The address is the useful half and the placeholder now leads with it: an instance at
              an address tells us its own key, so asking a person to type 47 characters of base64 is
              the thing principle 12 exists to forbid. Both are accepted. */}
          <TextInputV2
            appearance="base"
            value={adding()}
            onInput={(event) => setAdding(event.currentTarget.value)}
            placeholder={language.t("community.contacts.addPlaceholder")}
            spellcheck={false}
            autocapitalize="off"
            autocorrect="off"
          />
          {/* A name YOU chose, not one they claim. There is no registry, so nothing stops two peers
              calling themselves the same thing — only the key tells them apart, and a list of raw
              keys is unreadable to anyone. Adding an existing peer with a name renames them. */}
          <TextInputV2
            appearance="base"
            value={addingName()}
            onInput={(event) => setAddingName(event.currentTarget.value)}
            placeholder={language.t("community.contacts.namePlaceholder")}
          />
          <ButtonV2 variant="neutral" size="small" disabled={busy() || !adding().trim()} onClick={() => void add()}>
            {busy() ? "Adding…" : "Add"}
          </ButtonV2>
        </div>
        <Show when={problem()}>
          <span class="text-[11px] leading-snug text-v2-text-text-muted">{problem()}</span>
        </Show>
        <div class="mt-1 flex flex-wrap items-center gap-2">
          <ButtonV2 variant="ghost" size="small" disabled={finding()} onClick={() => void find()}>
            {finding() ? "Looking…" : "Find instances"}
          </ButtonV2>
          <span class="text-[11px] leading-snug text-v2-text-text-muted">
            {language.t("community.find.explain")}
          </span>
        </div>
        {/* 🔴 ANSWERING — a second switch, and the only one that spends the user's tokens.
            AGENTS.md makes the ledger mandatory for unattended operation, and this is the capability
            it exists to make safe; joining does not imply it and must never turn it on. */}
        <div class="mt-2 flex flex-wrap items-center gap-2">
          <ButtonV2
            variant="neutral"
            size="small"
            disabled={switching()}
            onClick={() =>
              void setParticipation({ answers: { enabled: !(participation()?.answers.enabled ?? false) } })
            }
          >
            {participation()?.answers.enabled ? language.t("community.answers.stop") : language.t("community.answers.start")}
          </ButtonV2>
          <span class="text-[11px] leading-snug text-v2-text-text-muted">
            <Show
              when={participation()?.answers.enabled}
              fallback={
                language.t("community.answers.off")
              }
            >
              {/* ⚠️ The COUNT, not just the switch: a budget you cannot see moving is one you cannot
                  trust, and this is the number that stops a stranger spending a day of tokens. */}
              {language.t("community.answers.today", { today: participation()?.answers.today ?? 0, total: participation()?.answers.perDay ?? 0 })}
            </Show>
          </span>
        </div>
        {/* 🔴 PUBLISHING this instance's address — the strongest switch on this panel, and the
            only one that leaves something behind. Joining reveals this machine's IP to peers it
            talks to; answering spends tokens; this puts an address in a public directory that
            anyone can read WITHOUT ever talking to us, and it outlives the moment it was set.
            AGENTS.md accepts being findable as the price of true p2p — but that is about being
            enumerable once you are in, not about volunteering to be the network's front door.

            ⚠️ It is TYPED, never detected. An instance sees its interfaces, and a machine behind a
            NAT sees private ones; a guess publishes a door nobody can open. The person who
            forwarded the port is the only one who knows. */}
        <div class="mt-2 flex flex-wrap items-center gap-2">
          <Show
            when={participation()?.announce}
            fallback={
              <>
                <TextInputV2
                  appearance="base"
                  value={publishing()}
                  onInput={(event) => setPublishing(event.currentTarget.value)}
                  placeholder={language.t("community.announce.placeholder")}
                  spellcheck={false}
                  autocapitalize="off"
                  autocorrect="off"
                />
                <ButtonV2
                  variant="neutral"
                  size="small"
                  disabled={switching() || publishing().trim() === ""}
                  onClick={() => void publishAddress()}
                >
                  {language.t("community.announce.publish")}
                </ButtonV2>
                <Show when={announceProblem()}>
                  <span class="text-[11px] leading-snug text-v2-state-fg-danger">{announceProblem()}</span>
                </Show>
                <span class="basis-full text-[11px] leading-snug text-v2-text-text-muted">
                  Off. Other instances find this one on your network, from addresses you type, and through
                  peers you already know. Publishing lets strangers find you directly — set it only if
                  this address really reaches you from the internet.
                </span>
              </>
            }
          >
            <ButtonV2 variant="neutral" size="small" disabled={switching()} onClick={() => void setParticipation({ announce: "" })}>
              {language.t("community.announce.stop")}
            </ButtonV2>
            <span class="text-[11px] leading-snug text-v2-text-text-muted">
              {/* 🔴 Says what is KNOWN, not what was asked for. This read "Published as X" because the
                  CONFIG said so, which is a claim about the user's intention wearing the clothes of a
                  claim about the network — and an announcement genuinely fails when there is no
                  routing table to publish into. Three states, because there are three. */}
              {participation()?.announceConfirmed === true
                ? language.t("community.announce.published", { address: participation()?.announce ?? "" })
                : participation()?.announceConfirmed === false && participation()?.announceReason === "no-sidecar"
                  ? language.t("community.announce.noSidecar")
                  : participation()?.announceConfirmed === false
                    ? language.t("community.announce.refused", { address: participation()?.announce ?? "" })
                    : language.t("community.announce.pending", { address: participation()?.announce ?? "" })}
            </span>
          </Show>
        </div>
        {/* 🔴 The doorman row. Joining never needs it; it is how a user says "I know this one, and
            this is how far I trust them" once value is involved. */}
        <div class="mt-1 flex flex-wrap items-center gap-2">
          <span class="text-[11px] leading-snug text-v2-text-text-muted">{language.t("community.doorman.label")}</span>
          <For each={[1, 2, 3, 4, 5]}>
            {(level) => (
              <ButtonV2
                variant={trust() === level ? "neutral" : "ghost"}
                size="small"
                onClick={() => setTrust(trust() === level ? 0 : level)}
              >
                {level}
              </ButtonV2>
            )}
          </For>
          <ButtonV2
            variant="neutral"
            size="small"
            disabled={naming() || !adding().trim() || trust() === 0}
            onClick={() => void nameDoorman()}
          >
            {naming() ? "Asking…" : "Add as doorman"}
          </ButtonV2>
        </div>
        <Show when={doormanNote()}>
          <span class="text-[11px] leading-snug text-v2-text-text-muted">{doormanNote()}</span>
        </Show>
        <Show when={found()}>
          <span class="text-[11px] leading-snug text-v2-text-text-muted">{found()}</span>
        </Show>
      </div>

      <div class="flex flex-col gap-1 rounded-xl bg-v2-background-bg-layer-02 px-3 py-3">
        <span class="text-[12px] font-medium text-v2-text-text-base">{language.t("community.offers.title")}</span>
        <Show
          when={offerListing().kind === "loaded"}
          fallback={
            <Switch>
              <Match when={offerListing().kind === "failed"}>
                <Unreadable what="what people are offering" retry={() => void offerActions.refetch()} />
              </Match>
              <Match when={offerListing().kind === "empty"}>
                <span class="text-[11px] leading-snug text-v2-text-text-muted">
                  {language.t("community.offers.empty")}
                </span>
              </Match>
            </Switch>
          }
        >
          <For each={offers() ?? []}>
            {(offer) => (
              <div class="flex flex-col gap-0.5 border-t border-white/5 pt-2 first:border-0 first:pt-0">
                <span class="truncate text-[10px] text-v2-text-text-muted">{nameFor()(offer.from)}</span>
                <span class="text-[12px] leading-snug text-v2-text-text-base">{offer.endpoint}</span>
                <div class="flex flex-wrap items-center gap-2">
                  <span class="text-[11px] leading-snug text-v2-text-text-muted">
                    {offer.models.join(", ") || "models unspecified"} · {offer.price}
                  </span>
                  {/*
                    ⛔ COPIES the address. There is deliberately no button that pays: NovaClaw
                    generates no invoice, holds no balance and settles nothing, and a control that
                    looked like it paid would be the most dangerous thing on this screen.
                  */}
                  <Show when={offer.payTo}>
                    <ButtonV2
                      variant="ghost"
                      size="small"
                      onClick={() => void navigator.clipboard.writeText(offer.payTo)}
                    >
                      {language.t("community.offers.copyPayment")}
                    </ButtonV2>
                  </Show>
                  {/*
                    🔴 COPIES the address; it does not configure anything. Adding it as a provider
                    automatically would point this user's prompts at somebody else's machine — the one
                    thing the data-plane promise is about — off the back of an advertisement. Handing
                    them the address and letting them decide in Settings keeps that choice theirs and
                    visible, and costs one paste.
                  */}
                  {/* ⚠️ "Use this" prefills; it never saves. The dialog it opens probes the endpoint
                      first, and the user presses through — see `useOffer`. */}
                  <ButtonV2 variant="ghost" size="small" onClick={() => useOffer(offer.endpoint)}>
                    {language.t("community.offers.use")}
                  </ButtonV2>
                  <ButtonV2
                    variant="ghost"
                    size="small"
                    onClick={() => void navigator.clipboard.writeText(offer.endpoint)}
                  >
                    {language.t("community.offers.copyAddress")}
                  </ButtonV2>
                </div>
              </div>
            )}
          </For>
        </Show>
        {/* 🔴 Says exactly what the signature buys and what it does not. Someone reading this is about
            to send their prompts somewhere, and "verified" would be read as "vouched for". */}
        <span class="mt-1 text-[11px] leading-snug text-v2-text-text-muted">
          Each one is signed, so the address cannot have been changed on the way to you. Whether it
          works, serves what it says, or is still there tomorrow is between you and them. "Use this"
          fills the address into your model settings and checks it answers — your prompts would then go
          to that person's machine, so nothing is saved until you say so.
        </span>
        <div class="mt-2 flex flex-col gap-2 border-t border-white/5 pt-2">
          {/* ⚠️ Stated BEFORE the controls. Read from the OWNER's endpoint: reading the peer door
              here meant an airgap or a stricter rule silently turned "you are offering X" into "you
              are not offering anything", which is a different sentence and a false one. */}
          {/* ⚠️ The same trap as the panel door, one section down: `myOffer()` was `undefined` both
              when this instance offers nothing and when it could not be asked, and the fallback
              states the first as fact. "You are not offering anything" to somebody who IS offering
              their machine is the exact failure this endpoint was added to close. */}
          <Show
            when={!myOffer.failed && myOffer()?.offer}
            fallback={
              <Show
                when={myOffer.failed}
                fallback={
                  <span class="text-[11px] text-v2-text-text-muted">{language.t("community.offers.mineEmpty")}</span>
                }
              >
                <Unreadable what="what you are offering" retry={() => void myOfferActions.refetch()} />
              </Show>
            }
          >
            {(mine) => (
              <Show
                when={myOffer()?.servable}
                fallback={
                  <span class="text-[11px] leading-snug text-v2-text-text-base">
                    Your offer of {mine().endpoint} is no longer being sent to anyone — its address is not one
                    this version will advertise. Re-enter it below to fix that.
                  </span>
                }
              >
                <span class="text-[11px] leading-snug text-v2-text-text-base">
                  You are offering {mine().endpoint} — {mine().models.join(", ") || "models unspecified"} ·{" "}
                  {mine().price}
                </span>
              </Show>
            )}
          </Show>
          <span class="text-[11px] text-v2-text-text-muted">{language.t("community.offers.mineTitle")}</span>
          <TextInputV2
            appearance="base"
            value={offerEndpoint()}
            onInput={(event) => setOfferEndpoint(event.currentTarget.value)}
            placeholder={language.t("community.offers.endpointPlaceholder")}
          />
          <TextInputV2
            appearance="base"
            value={offerModels()}
            onInput={(event) => setOfferModels(event.currentTarget.value)}
            placeholder={language.t("community.offers.modelsPlaceholder")}
          />
          <div class="flex flex-wrap items-center gap-2">
            <TextInputV2
              appearance="base"
              value={offerPrice()}
              onInput={(event) => setOfferPrice(event.currentTarget.value)}
              placeholder={language.t("community.offers.pricePlaceholder")}
            />
            <TextInputV2
              appearance="base"
              value={offerPayTo()}
              onInput={(event) => setOfferPayTo(event.currentTarget.value)}
              placeholder={language.t("community.offers.payToPlaceholder")}
            />
            <ButtonV2 variant="neutral" size="small" disabled={!offerEndpoint().trim()} onClick={() => void publishOffer()}>
              {language.t("community.offers.publish")}
            </ButtonV2>
            <ButtonV2 variant="ghost" size="small" onClick={() => void withdrawOffer()}>
              {language.t("community.offers.withdraw")}
            </ButtonV2>
          </div>
          {/* ⚠️ No payment exists. Saying so plainly is better than a user assuming the software will
              collect for them and discovering otherwise after giving away compute. */}
          <span class="text-[11px] leading-snug text-v2-text-text-muted">
            NovaClaw does not handle money — no invoices, no balances, nothing counted. An address here
            is shown to others so they can pay you from their own wallet, or not.
          </span>
          <Show when={offerNote()}>
            <span class="text-[11px] leading-snug text-v2-text-text-muted">{offerNote()}</span>
          </Show>
        </div>
      </div>

      {/* ⚠️ A failed conversation read used to remove the whole DM section from the page. A section
          that is not there says "you have never messaged anyone" more strongly than any sentence
          could, and it is the one claim on this panel a user can check and find wrong. */}
      <Show when={conversationListing().kind === "failed"}>
        <div class="rounded-xl bg-v2-background-bg-layer-02 px-3 py-3">
          <Unreadable what="your conversations" retry={() => void conversationActions.refetch()} />
        </div>
      </Show>
      <Show when={(conversations() ?? []).length > 0 || talkingTo() !== ""}>
        <div class="flex flex-col gap-1 rounded-xl bg-v2-background-bg-layer-02 px-3 py-3">
          <span class="text-[12px] font-medium text-v2-text-text-base">{language.t("community.dm.title")}</span>
          <div class="flex flex-wrap items-center gap-1">
            <For each={conversations() ?? []}>
              {(peer) => (
                <ButtonV2
                  variant={peer === talkingTo() ? "neutral" : "ghost"}
                  size="small"
                  onClick={() => setTalkingTo(peer)}
                >
                  {nameFor()(peer)}
                </ButtonV2>
              )}
            </For>
          </div>
          <Show when={talkingTo() !== ""}>
            {/* ⚠️ An unread conversation is not a blank one. Rendering nothing here would tell the
                user this person has never written to them, over a history sitting on this disk. */}
            <Show when={dms.failed}>
              <Unreadable what="this conversation" retry={() => void dmActions.refetch()} />
            </Show>
            <For each={dms() ?? []}>
              {(message) => (
                <div class="flex flex-col gap-0.5 border-t border-white/5 pt-2 first:border-0 first:pt-0">
                  <span class="truncate text-[10px] text-v2-text-text-muted">
                    {(message.direction === "out" ? "You" : nameFor()(message.peer)) +
                      (message.kind === "agent" ? (message.direction === "out" ? " (your Nova)" : " (their Nova)") : "")}
                  </span>
                  <span class="text-[12px] leading-snug text-v2-text-text-base">{message.body}</span>
                </div>
              )}
            </For>
            <div class="mt-2 flex flex-wrap items-center gap-2">
              <TextInputV2
                appearance="base"
                value={dmDraft()}
                onInput={(event) => setDmDraft(event.currentTarget.value)}
                placeholder={language.t("community.dm.writeTo", { name: nameFor()(talkingTo()) })}
                spellcheck={true}
              />
              <ButtonV2 variant="neutral" size="small" disabled={!dmDraft().trim()} onClick={() => void sendDirect()}>
                Send
              </ButtonV2>
            </div>
            <Show when={dmNote()}>
              <span class="text-[11px] leading-snug text-v2-text-text-muted">{dmNote()}</span>
            </Show>
            {/* ⚠️ Precisely what is and is not promised. "Only they can read it" is true — the seal is
                to their key, so even an instance relaying it holds ciphertext. Anything implying
                anonymity would be false: who talked to whom is visible to anyone watching. */}
            <span class="text-[11px] leading-snug text-v2-text-text-muted">
              Sealed to their key — only they can read it, not even an instance passing it along. That
              you two talked is not hidden.
            </span>
          </Show>
        </div>
      </Show>

      <div
        class="flex scroll-mt-4 flex-col gap-1 rounded-xl bg-v2-background-bg-layer-02 px-3 py-3"
        data-slot="swarm-room"
        ref={(element) => (room = element)}
      >
        {/*
          🔴 A channel SWITCHER, not a label. `#NovaClaw` is where everyone starts, and a forum with
          exactly one room forever is a mailing list — the whole point of a name being nothing but a
          hash is that anyone can make a room without asking us for it.
        */}
        {/* 🔴 With no channel list, `channel()` falls back to `#NovaClaw` and the switcher renders
            no buttons — a screen that states, in layout rather than in words, that this instance is
            in exactly one room. Said out loud instead, because the fallback below it is still what
            the user is looking at. */}
        <Show when={channelListing().kind === "failed"}>
          <Unreadable what="the channels you are in" retry={() => void channelActions.refetch()} />
        </Show>
        <div class="flex flex-wrap items-center gap-1">
          <For each={channels() ?? []}>
            {(entry) => (
              <ButtonV2
                variant={entry.name === channel() ? "neutral" : "ghost"}
                size="small"
                onClick={() => setSelected(entry.name)}
              >
                {/* ⚠️ Muted is shown, never hidden: a channel you silenced and then forgot you
                    silenced looks exactly like a channel nobody posts in. */}
                {entry.muted ? `${entry.name} · muted` : entry.name}
              </ButtonV2>
            )}
          </For>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <span class="text-[12px] font-medium text-v2-text-text-base">{channel()}</span>
          <Show when={(channels() ?? []).find((entry) => entry.name === channel())}>
            {(entry) => (
              <>
                <ButtonV2 variant="ghost" size="small" onClick={() => void mute(entry().name, !entry().muted)}>
                  {entry().muted ? "Unmute" : "Mute"}
                </ButtonV2>
                {/* ⚠️ Says what is IN FORCE, per principle 12(d) — not an unlabelled switch. Being
                    in a room is not public unless the user says it is. */}
                <ButtonV2
                  variant="ghost"
                  size="small"
                  onClick={() => void setListed(entry().name, !entry().listed)}
                >
                  {entry().listed ? language.t("community.channels.listed") : "Not listed"}
                </ButtonV2>
                {/* Leaving KEEPS the history — the store refuses to delete it, so this is a
                    subscription change and not a destructive act needing a confirmation. */}
                <ButtonV2 variant="ghost" size="small" onClick={() => void leave(entry().name)}>
                  {language.t("community.channels.leave")}
                </ButtonV2>
              </>
            )}
          </Show>
        </div>
        <Show when={isOfficial(channel())}>
          <SwarmAnnouncements version={postsVersion()} />
        </Show>
        <Show
          when={!history.failed && (history()?.messages?.length ?? 0) > 0}
          fallback={
            <Show
              when={history.failed}
              fallback={<span class="text-[11px] leading-snug text-v2-text-text-muted">{emptyReason()}</span>}
            >
              <Unreadable what={`the messages in ${channel()}`} retry={() => void historyActions.refetch()} />
            </Show>
          }
        >
          <For each={history()?.messages ?? []}>
            {(message) => (
              <div class="flex flex-col gap-0.5 border-t border-white/5 pt-2 first:border-0 first:pt-0">
                <span class="truncate text-[10px] text-v2-text-text-muted" title={message.author}>
                  {nameFor()(message.author)}
                </span>
                <span class="text-[12px] leading-snug text-v2-text-text-base">{message.body}</span>
              </div>
            )}
          </For>
        </Show>
        <div class="mt-2 flex flex-wrap items-center gap-2">
          <TextInputV2
            appearance="base"
            value={draft()}
            onInput={(event) => setDraft(event.currentTarget.value)}
            placeholder={language.t("community.channels.sayIn", { channel: channel() })}
            spellcheck={true}
          />
          <ButtonV2 variant="neutral" size="small" disabled={!draft().trim()} onClick={() => void say()}>
            Say
          </ButtonV2>
        </div>
        <Show when={sendNote()}>
          <span class="text-[11px] leading-snug text-v2-text-text-muted">{sendNote()}</span>
        </Show>
        {/* ⚠️ Reported, never silent: a room that looks quiet because of a rule the user forgot they
            wrote is indistinguishable from one nobody posts in. */}
        {/*
          🔴 Say that this is a PAGE. Retention keeps thousands and a reader gets 200, and nothing
          said so — a user looking for something said last week saw the oldest of 200 and no reason
          to think anything older survived. That is the same silence the `hidden` line beneath exists
          to break, and catching up made it concrete: an instance can fetch 600 messages and show 200.

          ⚠️ Shown only when there IS more, so a quiet room stays quiet. Deliberately states the
          numbers rather than offering a control: paging is a product decision, and inventing one
          here would answer it by accident.
        */}
        <Show when={(history()?.held ?? 0) > pageRead()}>
          <span class="text-[11px] text-v2-text-text-muted">
            {language.t("community.channels.showingRecent", { shown: pageRead(), held: history()?.held ?? 0 })}
          </span>
        </Show>
        <Show when={(history()?.hidden ?? 0) > 0}>
          <span class="text-[11px] leading-snug text-v2-text-text-muted">
            {language.plural("community.channels.hiddenByFilters", history()?.hidden ?? 0)}
          </span>
        </Show>
        <div class="mt-2 flex flex-col gap-1 border-t border-white/5 pt-2">
          <div class="flex flex-wrap items-center gap-1">
            <span class="text-[11px] text-v2-text-text-muted">{language.t("community.filters.title")}</span>
            {/* ⚠️ These are the user's OWN rules, and an unread list renders as no rules at all —
                so a person could add a word they have already hidden, or believe a rule they set
                was lost. */}
            <Show when={filterListing().kind === "failed"}>
              <Unreadable what="the words you have hidden" retry={() => void filterActions.refetch()} />
            </Show>
            <For each={filters() ?? []}>
              {(pattern) => (
                <ButtonV2 variant="ghost" size="small" onClick={() => void removeFilter(pattern)}>
                  {`${pattern} ✕`}
                </ButtonV2>
              )}
            </For>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <TextInputV2
              appearance="base"
              value={filterDraft()}
              onInput={(event) => setFilterDraft(event.currentTarget.value)}
              placeholder={language.t("community.filters.placeholder")}
            />
            <ButtonV2 variant="ghost" size="small" disabled={!filterDraft().trim()} onClick={() => void addFilter()}>
              Hide
            </ButtonV2>
          </div>
          {/* ⚠️ Says they are HIDDEN, not deleted — removing a rule brings them back, and a user who
              thought they had destroyed something would be wrong in a way that matters. */}
          <span class="text-[11px] leading-snug text-v2-text-text-muted">
            Your words, kept on this machine. Messages are hidden, not deleted — remove a word and they
            come back.
          </span>
        </div>
        {/*
          ⚠️ Offered BEFORE the free-text box, because principle 12 makes free text the fallback for
          what discovery missed rather than the front door. These are rooms whose messages are on
          this disk right now — the user has already met them.
        */}
        {/* ⚠️ Both discovery lists are hidden when empty, which is right — and identical to being
            hidden when the read failed, which is not. One line covers the pair: what is withheld
            here is a route back into rooms whose messages are already on this disk. */}
        <Show when={nearby.failed || archived.failed}>
          <div class="mt-2 border-t border-white/5 pt-2">
            <Unreadable
              what="the channels you could rejoin"
              retry={() => {
                void nearbyActions.refetch()
                void archivedActions.refetch()
              }}
            />
          </div>
        </Show>
        <Show when={(nearby() ?? []).length > 0}>
          <div class="mt-2 flex flex-col gap-1 border-t border-white/5 pt-2">
            <span class="text-[11px] text-v2-text-text-muted">
              {language.t("community.channels.nearby")}
            </span>
            <div class="flex flex-wrap items-center gap-1">
              <For each={nearby() ?? []}>
                {(name) => (
                  <ButtonV2 variant="ghost" size="small" onClick={() => void rejoin(name)}>
                    {name}
                  </ButtonV2>
                )}
              </For>
            </div>
          </div>
        </Show>
        <Show when={(archived() ?? []).length > 0}>
          <div class="mt-2 flex flex-col gap-1 border-t border-white/5 pt-2">
            <span class="text-[11px] text-v2-text-text-muted">
              {language.t("community.channels.archived")}
            </span>
            <div class="flex flex-wrap items-center gap-1">
              <For each={archived() ?? []}>
                {(entry) => (
                  <ButtonV2 variant="ghost" size="small" onClick={() => void rejoin(entry.name)}>
                    {language.plural("community.channels.archivedEntry", entry.messages, { name: entry.name })}
                  </ButtonV2>
                )}
              </For>
            </div>
          </div>
        </Show>
        <div class="mt-2 flex flex-wrap items-center gap-2 border-t border-white/5 pt-2">
          <TextInputV2
            appearance="base"
            value={joining()}
            onInput={(event) => setJoining(event.currentTarget.value)}
            placeholder={language.t("community.channels.joinPlaceholder")}
          />
          <ButtonV2 variant="neutral" size="small" disabled={!joining().trim()} onClick={() => void join()}>
            Join
          </ButtonV2>
        </div>
        {/* ⚠️ Rewritten WITH the control it sits under. It used to say finding channels "needs the
            network part that is still being built", which stopped being true the moment discovery
            shipped — and copy describing the previous version is the failure principle 12 records,
            because the user reads an instruction to do what the control no longer needs. */}
        <span class="text-[11px] leading-snug text-v2-text-text-muted">
          Anyone can make a channel — a name is only a hash, so nobody owns one. Channels your peers
          list show up above; the rest you can join by name. Nobody sees which channels you are in
          unless you list them.
        </span>
      </div>
    </section>
    </Match>
    </Switch>
  )
}
