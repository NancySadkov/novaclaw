import { ButtonV2 } from "@novaclaw/ui/v2/button-v2"
import { TextInputV2 } from "@novaclaw/ui/v2/text-input-v2"
import { For, Show, createMemo, createSignal, type Component } from "solid-js"
import { useGlobal } from "@/context/global"
import { useServer } from "@/context/server"
import {
  communityAddContact,
  communityAnnouncements,
  communityInstances,
  communityParticipation,
  communitySetParticipation,
  communityVerifyInstance,
  type CommunityInstance,
} from "@/utils/community-api"
import { createSettledResource } from "@/utils/settled-resource"

const MINUTE = 60_000

export const ago = (at: number, now: number = Date.now()): string => {
  const elapsed = Math.max(0, now - at)
  if (elapsed < MINUTE) return "just now"
  if (elapsed < 60 * MINUTE) return `${Math.floor(elapsed / MINUTE)} min ago`
  if (elapsed < 24 * 60 * MINUTE) return `${Math.floor(elapsed / (60 * MINUTE))} h ago`
  return new Date(at).toLocaleDateString()
}

export const shortKey = (networkID: string): string =>
  networkID.startsWith("nid_") ? `${networkID.slice(0, 12)}…` : networkID

const FOUND_VIA: Record<string, string> = {
  lan: "your network",
  manual: "an address you typed",
  px: "another instance",
  dht: "the public directory",
  dns: "a seed name",
}

export const verifyFailure = (reason: string | undefined): string => {
  switch (reason) {
    case "no-route":
      return "No address is known for it."
    case "unreachable":
      return "Nothing answered at its addresses."
    case "not-joined":
      return "It answered, but its Swarm is off."
    case "busy":
      return "It is turning requests away right now."
    case "wrong-identity":
      return "Something answered but could not prove this key. Do not trust that address."
    case "offline":
      return "Your Swarm is off, so nothing was asked."
    default:
      return "It could not be checked."
  }
}

const useConnection = () => {
  const server = useServer()
  const global = useGlobal()
  return createMemo(() => server.current ?? global.servers.list()[0])
}

export const SwarmAnnouncements: Component<{ readonly version?: number }> = (props) => {
  const connection = useConnection()
  const [announcements, actions] = createSettledResource(
    () => {
      const value = connection()
      return value === undefined ? undefined : ([value, props.version ?? 0] as const)
    },
    ([value]) => communityAnnouncements(value.http),
  )
  return (
    <section
      class="flex flex-col gap-2 rounded-xl border border-amber-300/15 bg-v2-background-bg-layer-02 px-3 py-3"
      data-slot="swarm-announcements"
    >
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-[12px] font-medium text-amber-100">Pinned: official announcements</span>
        <ButtonV2 variant="ghost" size="small" class="ml-auto" onClick={() => void actions.refetch()}>
          Refresh
        </ButtonV2>
      </div>
      <Show
        when={!announcements.failed}
        fallback={
          <span class="text-[11px] text-v2-state-fg-danger">Could not read announcements from this instance.</span>
        }
      >
        <Show
          when={(announcements() ?? []).length > 0}
          fallback={
            <span class="text-[11px] leading-snug text-v2-text-text-muted">
              None yet. They reach you through the instances you know, signed by the NovaClaw project, so they still
              arrive if novaclaw.app is down. Use Find instances above to fetch them.
            </span>
          }
        >
          <For each={announcements() ?? []}>
            {(item) => (
              <article class="flex flex-col gap-0.5 border-t border-white/5 pt-2 first:border-0 first:pt-0" data-slot="swarm-announcement">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="text-[12px] font-medium text-v2-text-text-base">{item.title}</span>
                  <span
                    class="rounded-full bg-emerald-400/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300"
                    title={`Signed by ${item.key}`}
                    data-slot="swarm-announcement-signed"
                  >
                    ✓ Signed by NovaClaw
                  </span>
                  <span class="text-[10px] text-v2-text-text-muted">{new Date(item.at).toLocaleString()}</span>
                </div>
                <span class="whitespace-pre-wrap text-[12px] leading-snug text-v2-text-text-base">{item.body}</span>
              </article>
            )}
          </For>
        </Show>
      </Show>
      <span class="text-[10px] leading-snug text-v2-text-text-muted">
        Only posts signed with the project key built into this app get the badge; forgeries are dropped on
        arrival. Everything below them is written by other instances: anyone can reply, nobody vouches for it.
      </span>
    </section>
  )
}

export const SwarmSelf: Component = () => {
  const connection = useConnection()
  const [participation, actions] = createSettledResource(connection, (value) => communityParticipation(value.http))
  const [draft, setDraft] = createSignal<string | undefined>(undefined)
  const [note, setNote] = createSignal("")
  const save = async () => {
    const current = connection()
    const name = (draft() ?? "").trim()
    if (!current) return
    try {
      await communitySetParticipation(current.http, { name })
      setDraft(undefined)
      setNote(name === "" ? "Name cleared." : "Saved. Peers see it the next time they check your identity.")
      await actions.refetch()
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error))
    }
  }
  return (
    <div class="flex flex-col gap-1" data-slot="swarm-self-name">
      <span class="text-[11px] text-v2-text-text-muted">Name other instances see</span>
      <div class="flex flex-wrap items-center gap-2">
        <TextInputV2
          appearance="base"
          value={draft() ?? participation()?.name ?? ""}
          onInput={(event) => setDraft(event.currentTarget.value)}
          placeholder="e.g. Ada's Nova"
          maxLength={64}
        />
        <ButtonV2 variant="neutral" size="small" disabled={draft() === undefined} onClick={() => void save()}>
          Save
        </ButtonV2>
      </div>
      <span class="text-[10px] leading-snug text-v2-text-text-muted">
        Signed with your key, so peers know it came from you. Anyone can choose any name, so it never proves who you
        are — your key does.
      </span>
      <Show when={note()}>
        <span class="text-[11px] text-v2-text-text-muted">{note()}</span>
      </Show>
    </div>
  )
}

export const SwarmInstances: Component<{ readonly onMessage: (networkID: string) => void }> = (props) => {
  const connection = useConnection()
  const [instances, actions] = createSettledResource(connection, (value) => communityInstances(value.http))
  const [checking, setChecking] = createSignal("")
  const [notes, setNotes] = createSignal<Record<string, string>>({})

  const note = (networkID: string, text: string) => setNotes({ ...notes(), [networkID]: text })

  const check = async (instance: CommunityInstance) => {
    const current = connection()
    if (!current) return
    setChecking(instance.networkID)
    try {
      const result = await communityVerifyInstance(current.http, instance.networkID)
      note(
        instance.networkID,
        result.verified ? `Proved its key just now at ${result.route ?? "its address"}.` : verifyFailure(result.reason),
      )
      await actions.refetch()
    } catch (error) {
      note(instance.networkID, error instanceof Error ? error.message : String(error))
    } finally {
      setChecking("")
    }
  }

  const keep = async (instance: CommunityInstance) => {
    const current = connection()
    if (!current) return
    await communityAddContact(current.http, {
      networkID: instance.networkID,
      ...(instance.name === undefined ? {} : { petname: instance.name }),
      routes: [...instance.routes],
    })
    note(instance.networkID, "Added to the people you know.")
    await actions.refetch()
  }

  return (
    <section class="flex flex-col gap-2 rounded-xl bg-v2-background-bg-layer-02 px-3 py-3" data-slot="swarm-instances">
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-[12px] font-medium text-v2-text-text-base">
          Instances
          <Show when={instances() !== undefined}>{` (${instances()?.length ?? 0})`}</Show>
        </span>
        <ButtonV2 variant="ghost" size="small" class="ml-auto" onClick={() => void actions.refetch()}>
          Refresh
        </ButtonV2>
      </div>
      <Show when={instances.failed}>
        <span class="text-[11px] text-v2-state-fg-danger">Could not read the instances this one knows.</span>
      </Show>
      <Show when={!instances.failed && (instances() ?? []).length === 0}>
        <span class="text-[11px] leading-snug text-v2-text-text-muted">
          None yet. Use Find instances below, or type another instance's address.
        </span>
      </Show>
      <For each={instances() ?? []}>
        {(instance) => (
          <div class="flex flex-col gap-1 rounded-lg border border-white/5 px-3 py-2" data-slot="swarm-instance" data-network-id={instance.networkID}>
            <div class="flex flex-wrap items-center gap-2">
              <span class="min-w-0 truncate text-[12px] font-medium text-v2-text-text-base">
                {instance.petname ?? instance.name ?? shortKey(instance.networkID)}
              </span>
              <Show
                when={instance.verifiedAt !== undefined}
                fallback={
                  <span
                    class="rounded-full bg-white/5 px-2 py-0.5 text-[10px] text-v2-text-text-muted"
                    data-slot="swarm-instance-unverified"
                  >
                    Not verified yet
                  </span>
                }
              >
                <span
                  class="rounded-full bg-emerald-400/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300"
                  data-slot="swarm-instance-verified"
                  title="It answered a fresh random challenge signed with this key."
                >
                  ✓ Identity verified {ago(instance.verifiedAt ?? 0)}
                </span>
              </Show>
              <Show when={instance.blocked}>
                <span class="text-[10px] text-v2-state-fg-danger">blocked</span>
              </Show>
            </div>
            <span class="select-text break-all font-mono text-[10px] text-v2-text-text-muted">{instance.networkID}</span>
            <span class="text-[11px] leading-snug text-v2-text-text-muted">
              {[
                instance.name === undefined
                  ? undefined
                  : instance.petname === undefined
                    ? "name chosen by them"
                    : `calls itself “${instance.name}”`,
                instance.source === undefined ? undefined : `found through ${FOUND_VIA[instance.source] ?? instance.source}`,
                instance.contact ? "in your contacts" : undefined,
                instance.routes[0],
              ]
                .filter((part): part is string => part !== undefined)
                .join(" · ")}
            </span>
            <div class="flex flex-wrap items-center gap-1">
              <ButtonV2
                variant="ghost"
                size="small"
                disabled={checking() === instance.networkID}
                onClick={() => void check(instance)}
              >
                {checking() === instance.networkID ? "Checking…" : "Check identity"}
              </ButtonV2>
              <Show when={!instance.blocked}>
                <ButtonV2 variant="ghost" size="small" onClick={() => props.onMessage(instance.networkID)}>
                  Message
                </ButtonV2>
              </Show>
              <Show when={!instance.contact}>
                <ButtonV2 variant="ghost" size="small" onClick={() => void keep(instance)}>
                  Add to contacts
                </ButtonV2>
              </Show>
            </div>
            <Show when={notes()[instance.networkID]}>
              <span class="text-[11px] leading-snug text-v2-text-text-muted" data-slot="swarm-instance-note">
                {notes()[instance.networkID]}
              </span>
            </Show>
          </div>
        )}
      </For>
      <span class="text-[10px] leading-snug text-v2-text-text-muted">
        Verified means the instance signed a fresh random challenge with its key, so whoever answered holds that key.
        It says nothing about who runs it. Only contacts can reach your Nova; everyone else's messages wait here for
        you.
      </span>
    </section>
  )
}
