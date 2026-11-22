import { createMemo, createSignal, Show, startTransition } from "solid-js"
import { SessionTitle } from "@novaclaw/core/session/title"
import { Icon } from "@novaclaw/ui/v2/icon"
import { Spinner } from "@novaclaw/ui/spinner"
import { ServerConnection, useServer } from "@/context/server"
import { useGlobal } from "@/context/global"
import { useServerSync } from "@/context/server-sync"
import { useTabs } from "@/context/tabs"
import { useLanguage } from "@/context/language"
import { errorMessage } from "@/pages/layout/helpers"
import { showToast } from "@/utils/toast"
import { sameDirectory } from "@/utils/path-key"
import type { AgentLike } from "@/apps/contacts"
import { roster } from "@/apps/contacts"
import { AgentV2 } from "@novaclaw/core/agent"

export function useNewAgentSpawn() {
  const server = useServer()
  const global = useGlobal()
  const sync = useServerSync()
  const tabs = useTabs()
  const language = useLanguage()

  const conn = createMemo(() => server.current)
  const ctx = createMemo(() => {
    const c = conn()
    return c ? global.ensureServerCtx(c) : undefined
  })
  const activeSync = () => ctx()?.sync ?? sync()
  const scratchDir = createMemo(() => (activeSync().data.path as { scratchDir?: string } | undefined)?.scratchDir)

  const [spawning, setSpawning] = createSignal(false)

  async function spawn(agentID?: string, agentFolder?: string, agentName?: string) {
    const agentTitle = (id: string) => agentName?.trim() || id
    const c = conn()
    const directory = agentFolder ?? scratchDir()
    if (!c || !directory || spawning()) return
    setSpawning(true)
    try {
      const cx = global.ensureServerCtx(c)
      const [childStore] = cx.sync.peek(directory, { bootstrap: false })
      const reusable = childStore.session.find(
        (s) =>
          !s.parentID &&
          (s.agent ?? undefined) === agentID &&
          sameDirectory(s.location.directory, directory) &&
          SessionTitle.isDefault(s.title) &&
          (s.tokens?.input ?? 0) + (s.tokens?.output ?? 0) === 0,
      )
      if (reusable) {
        const empty = await cx.sdk.client.v2.session
          .messages({ sessionID: reusable.id, limit: 1 })
          .then((result) => (result.data?.data ?? []).length === 0)
          .catch(() => false)
        if (empty) {
          startTransition(() => {
            const tab = tabs.addSessionTab({ server: ServerConnection.key(c), sessionId: reusable.id, agent: agentID })
            tabs.select(tab)
          })
          return
        }
      }
      const created = await cx.sdk.client.v2.session.create(
        agentID ? ({ agent: agentID, title: agentTitle(agentID) } as never) : { location: { directory } },
      )
      const sessionID = created.data?.data.id
      if (created.error || !sessionID) throw created.error ?? new Error("session create returned no id")
      cx.projects.open(directory)
      cx.projects.touch(directory)
      startTransition(() => {
        const tab = tabs.addSessionTab({ server: ServerConnection.key(c), sessionId: sessionID, agent: agentID })
        tabs.select(tab)
      })
    } catch (error) {
      showToast({
        title: language.t("common.requestFailed"),
        description: errorMessage(error, language.t("common.requestFailed")),
      })
    } finally {
      setSpawning(false)
    }
  }

  return {
    spawning,
    ready: createMemo(() => !!conn() && !!scratchDir()),
    spawn,
  }
}

export function NewAgentBar() {
  const server = useServer()
  const language = useLanguage()
  const agent = useNewAgentSpawn()

  const global = useGlobal()
  const conn = createMemo(() => server.current ?? global.servers.list()[0])
  const barCtx = createMemo(() => {
    const current = conn()
    return current ? global.ensureServerCtx(current) : undefined
  })
  const spawning = agent.spawning
  const agents = () => barCtx()?.agents.list()
  const agentsLoading = () => barCtx()?.agents.loading() ?? true
  const agentOptions = createMemo(() =>
    roster(agents() ?? []).map((view) => {
      const row = (agents() ?? []).find((item: AgentLike) => item.id === view.id)
      const shortChat = AgentV2.kindOf(row?.config) !== "agent"
      const configured = shortChat ? undefined : row?.config?.["directory"]
      const folder = typeof configured === "string" && configured.trim() !== "" ? configured : undefined
      return {
        id: view.id,
        name: view.name,
        avatar: view.avatar,
        folder: folder ?? language.t("agentConfig.folderScratch"),
        ownScratch: folder === undefined,
        shortChat,
      }
    }),
  )
  const defaultOfficerID = () =>
    agentOptions().find((option) => option.id === AgentV2.DEFAULT_COLLEAGUE_ID)?.id ?? agentOptions()[0]?.id
  const officer = createMemo(() => {
    const id = defaultOfficerID()
    const shown = agentOptions().find((option) => option.id === id)?.name?.trim()
    return { id, name: shown || id || AgentV2.DEFAULT_COLLEAGUE_ID }
  })
  const chosenFolder = () => {
    const id = officer().id
    if (id === undefined) return undefined
    const row = (agents() ?? []).find((entry: AgentLike) => entry.id === id)
    const configured = AgentV2.kindOf(row?.config) !== "agent" ? undefined : row?.config?.["directory"]
    if (typeof configured === "string" && configured.trim() !== "") return configured
    const workspace = row?.workspace?.trim()
    return workspace ? workspace : undefined
  }
  const canSpawn = createMemo(() => (chosenFolder() ? !!conn() : agent.ready()))
  const activate = () => {
    if (spawning()) return
    if (agentsLoading()) {
      showToast({
        title: language.t("common.requestFailed"),
        description: language.t("home.newAgent.notReady"),
      })
      return
    }
    if (!canSpawn()) {
      showToast({
        title: language.t("common.requestFailed"),
        description: language.t("home.newAgent.notReady"),
      })
      return
    }
    const id = officer().id
    if (id === undefined) {
      showToast({
        variant: "error",
        title: language.t("common.requestFailed"),
        description: language.t("home.newAgent.noColleagues"),
      })
      return
    }
    void agent.spawn(id, chosenFolder(), officer().name)
  }
  return (
    <div
      data-slot="home-new-agent"
      class="flex w-full items-center gap-2 rounded-[8px] bg-v2-background-bg-layer-01 px-3.5 py-3 ring-1 ring-v2-border-border-base transition-shadow focus-within:ring-2 focus-within:ring-[var(--v2-border-border-focus)]"
    >
      {/* Gold lead-in glyph - the skin's command bar opens with a gold mark (one accent, spent on
          the primary action; the hero + this bar are the home screen's two gold anchors). */}
      <Icon name="edit" size="normal" class="shrink-0 text-v2-icon-icon-accent" />
      {/* A BUTTON, because that is what it does (review H7). It used to be a readOnly text input with
          preventDefault() on pointerdown: a screen reader announced a text field the user could not
          type into, the preventDefault suppressed focus so a mouse user never focused the control they
          had just activated, and the Enter handler only ever reached people who tabbed to it. Nothing
          is typed here - the click creates the chat and the real composer is where words go (owner
          call 2026-07-14) - so the element says so. The input's look is kept verbatim; only the
          semantics changed. */}
      <button
        data-slot="home-new-agent-input"
        type="button"
        class="min-w-0 flex-1 cursor-pointer bg-transparent text-left text-[14px] text-v2-text-text-faint outline-none disabled:opacity-60"
        disabled={spawning()}
        onClick={() => activate()}
      >
        {language.t("home.newAgent.placeholder", { name: officer().name })}
      </button>
      <Show when={spawning()}>
        <Spinner class="size-4 shrink-0 text-v2-icon-icon-muted" />
      </Show>
      {/* NO OFFICER SELECTOR, and the words beside this glyph now say who (owner, 2026-09-27). The
          chip that stood here asked WHICH officer to open, on a bar whose only action is to open
          Nova's chat - so it made the common case a decision and hid the fact that there was a
          default at all. One front door, named in the words on it. */}
    </div>
  )
}
