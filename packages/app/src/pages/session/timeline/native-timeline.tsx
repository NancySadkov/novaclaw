import { createEffect, createMemo, createSignal, onCleanup, onMount, Show } from "solid-js"
import { NativeTranscript } from "@novaclaw/session-ui/v2/native-transcript"
import type { ReasoningFoldMode } from "@novaclaw/session-ui/v2/reasoning-fold"
import { indexOf as statsIndexOf, type ItemStat, type StatsIndex } from "@novaclaw/session-ui/v2/item-stats"
import { useExpertise } from "@/context/expertise"
import { useServerSync } from "@/context/server-sync"
import { useServer, type ServerConnection } from "@/context/server"
import { selectVisibleMessages } from "@/pages/session/revert-view"
import {
  cancelPendingPrompt,
  fetchPendingPrompts,
  kickPendingPrompts,
  pendingPromptsKick,
  type PendingPrompt,
} from "@/utils/session-pending-api"
import { useSettings } from "@/context/settings"
import { useGlobal } from "@/context/global"
import { instanceFetch, instanceLocated } from "@/utils/instance-fetch"
import { setAgentFileDirectory } from "@/apps/agent-file-link"
import { createBottomPinController, navigationTargetIndex } from "./native-scroll"
import { keepEqualRows, startPendingPoll } from "./pending-poll"
import { showToast } from "@/utils/toast"
import { isInFlightAssistant } from "@novaclaw/session-ui/v2/message-fold"
import { harnessWaitLabel, type HarnessWaitAttempt } from "../session-harness-wait"
import { useLanguage } from "@/context/language"
import { voiceStation } from "@/components/voice-station"
import { EmotionCapsule } from "@/components/emotion-capsule"
import { currentEmotion, emotionMark, emotionFor } from "@/utils/reply-voice"
import { emotionFace } from "@/utils/emotion-faces"
import { createSettledResource } from "@/utils/settled-resource"
import { Emotion } from "@novaclaw/core/emotion"
import { useNovaGarbStatus } from "@/utils/novagarb-status"

const AFFECT_FACE_MS = 5_000

type StatsWanted = {
  readonly http: ServerConnection.HttpBase
  readonly sessionID: string
  readonly settled: string
}

type AffectWanted = {
  readonly http: ServerConnection.HttpBase
  readonly sessionID: string
  readonly tick: number
  readonly count: number
}

export type NativeTimelineController = {
  navigateUser: (offset: number) => void
  scrollToUser: (messageID: string | undefined) => void
  scrollToBottom: () => void
}

export type NativeTimelineViewport = {
  ready: () => boolean
  read: () => { y: number; anchor?: { id: string; offset: number } } | undefined
  write: (position: { y: number; anchor?: { id: string; offset: number } } | undefined) => void
}

const REASONING_FOLD: Record<string, ReasoningFoldMode> = {
  normal: "collapsed",
  advanced: "collapsed",
  developer: "open",
}

export function NativeTimeline(props: {
  sessionID: string
  executionOpen?: boolean
  executionAttempt?: HarnessWaitAttempt
  onRevert?: (messageID: string) => void
  onRetry?: (messageID: string) => void | Promise<void>
  onChooseModel?: () => void
  onUnpinDevice?: (sessionID: string) => void | Promise<void>
  onStopCommand?: (callID: string, reason: string) => void | Promise<void>
  onEditQueued?: (messageID: string, text: string) => void
  revertMessageID?: string
  directory?: string
  maxToolTimeoutMs?: number
  viewport?: NativeTimelineViewport
  setController?: (controller: NativeTimelineController | undefined) => void
}) {
  const viewport = props.viewport
  const serverSync = useServerSync()
  const server = useServer()
  const sessionDirectory = () => props.directory
  createEffect(() => setAgentFileDirectory(props.directory))
  onCleanup(() => setAgentFileDirectory(undefined))
  const expertise = useExpertise()
  const settings = useSettings()
  const global = useGlobal()
  const language = useLanguage()
  const officer = () => {
    const id = serverSync().session.get(props.sessionID)?.agent
    const connection = server.current
    return connection
      ? global
          .ensureServerCtx(connection)
          .agents.list()
          .find((item) => item.id === id)
      : undefined
  }
  const agentNames = createMemo(() => {
    const current = server.current
    const roster = current ? global.ensureServerCtx(current).agents.list() : []
    return new Map(roster.map((agent) => [agent.id, agent.name?.trim() || undefined]))
  })
  const human = () =>
    serverSync().session.get(props.sessionID)?.agent === "owner" || officer()?.config?.["kind"] === "human"
  const replyColleague = async (messageID: string, text: string, replyID: string) => {
    const connection = server.current
    if (!connection?.http || !props.directory)
      throw new Error("Connection lost. Your reply is kept here; reconnect and try again.")
    await instanceLocated<{ sessionID: string }>(connection.http, {
      route: "api/agent/owner/reply",
      method: "POST",
      directory: props.directory,
      directoryVia: "header",
      timeoutMs: 30_000,
      body: { sessionID: props.sessionID, messageID, text, replyID },
    })
  }
  const likeMessage = (messageID: string) => {
    const connection = server.current
    if (!connection?.http || !props.directory) return
    void instanceFetch(connection.http, {
      route: `api/session/${encodeURIComponent(props.sessionID)}/message/${encodeURIComponent(messageID)}/like`,
      method: "POST",
      directory: props.directory,
      directoryVia: "header",
      timeoutMs: 15_000,
    }).catch((error: unknown) =>
      showToast({
        variant: "error",
        title: language.t("session.like.failed"),
        description: error instanceof Error ? error.message : String(error),
      }),
    )
  }
  const visualDelivery = () => officer()?.config?.["visualDelivery"] === true
  const levelFold = () => REASONING_FOLD[expertise.level()] ?? "collapsed"
  const applyPref = (pref: "auto" | "expanded" | "collapsed"): ReasoningFoldMode =>
    pref === "expanded" ? "open" : pref === "collapsed" ? "collapsed" : levelFold()
  const reasoningFold = createMemo<ReasoningFoldMode>(() => applyPref(settings.appearance.feedReasoningDisplay()))
  const toolFold = createMemo<ReasoningFoldMode>(() => applyPref(settings.appearance.feedToolDisplay()))
  const stored = createMemo(() => serverSync().nativeMessages.messages(props.sessionID) ?? [])
  const messages = createMemo(() => selectVisibleMessages(stored(), props.revertMessageID))
  const feelsAffect = () => officer()?.config?.["emotions"] === true && officer()?.config?.["visceralMode"] === true
  const [affectTick, setAffectTick] = createSignal(0)
  createEffect(() => {
    if (!feelsAffect()) return
    const timer = setInterval(() => setAffectTick((tick) => tick + 1), AFFECT_FACE_MS)
    onCleanup(() => clearInterval(timer))
  })
  const [affectFace] = createSettledResource<string | undefined, AffectWanted>(
    () => {
      const connection = server.current
      if (!feelsAffect() || !connection?.http) return undefined
      return { http: connection.http, sessionID: props.sessionID, tick: affectTick(), count: messages().length }
    },
    (wanted, info) =>
      instanceFetch<{ readonly face?: string }>(wanted.http, {
        route: `api/session/${encodeURIComponent(wanted.sessionID)}/affect`,
        timeoutMs: 15_000,
      }).then((answer) => answer?.face ?? info.value),
  )
  const feltBeat = createMemo(() =>
    !visualDelivery() ? undefined : feelsAffect() ? affectFace() : emotionMark(messages()),
  )
  const feltNow = createMemo(() => {
    if (!visualDelivery()) return undefined
    if (feelsAffect()) return affectFace()
    const felt = currentEmotion(messages())
    return felt === undefined ? undefined : (Emotion.resolve(felt)?.id ?? felt)
  })
  const [feltFace] = createSettledResource(
    () => {
      const emotion = feltNow()
      const agentID = officer()?.id
      const connection = server.current
      return emotion === undefined || agentID === undefined || !connection?.http
        ? undefined
        : { emotion, agentID: String(agentID), http: connection.http }
    },
    (wanted) => emotionFace(wanted.http, wanted.agentID, wanted.emotion),
  )
  const reconciling = () => serverSync().nativeMessages.reconciling(props.sessionID)
  const measuresItems = () => officer()?.config?.["perplexity"] === true || officer()?.config?.["geneStatistics"] === true
  const settledSteps = createMemo(() => {
    const completed = stored().filter((message) => message.type === "assistant" && message.time.completed).length
    return `${completed}:${serverSync().session.data.session_working(props.sessionID) ? "working" : "idle"}`
  })
  const [itemStats] = createSettledResource<StatsIndex | undefined, StatsWanted>(
    () => {
      const connection = server.current
      if (!measuresItems() || !connection?.http) return undefined
      return { http: connection.http, sessionID: props.sessionID, settled: settledSteps() }
    },
    (wanted, info) =>
      instanceFetch<{ readonly items?: readonly ItemStat[] }>(wanted.http, {
        route: `api/session/${encodeURIComponent(wanted.sessionID)}/item-statistics`,
        timeoutMs: 15_000,
      }).then((answer) => (answer?.items === undefined ? info.value : statsIndexOf(answer.items))),
  )

  const novaGarb = useNovaGarbStatus()
  const voiceName = () => {
    const name = officer()?.config?.["voiceName"]
    return typeof name === "string" && name.trim().length > 0 ? name.trim() : undefined
  }
  const voiceStyle = () => {
    const style = officer()?.config?.["voiceStyle"]
    return typeof style === "string" && style.trim().length > 0 ? style.trim() : undefined
  }
  const emotional = () => officer()?.config?.["voiceEmotional"] !== false
  onMount(() => onCleanup(voiceStation.showSession(props.sessionID)))
  const liveWriting = () => {
    const status = serverSync().session.data.session_status[props.sessionID]
    return status?.type === "busy" ? status.writing : undefined
  }
  const waitLabel = () =>
    harnessWaitLabel(props.executionAttempt, { transcriptReconciliation: reconciling(), writing: liveWriting() })

  const [pending, setPending] = createSignal<readonly PendingPrompt[]>([])
  const updatePending = (rows: readonly PendingPrompt[]) =>
    setPending((current) => {
      return keepEqualRows(
        current,
        rows.filter((row) => row.delivery === "queue"),
        (a, b) =>
          a.id === b.id &&
          a.text === b.text &&
          a.delivery === b.delivery &&
          a.editable === b.editable &&
          a.timeCreated === b.timeCreated,
      )
    })
  const cancelQueued = async (messageID: string, edit = false) => {
    const conn = server.current
    const directory = sessionDirectory()
    if (!conn || !directory) return
    const row = pending().find((item) => item.id === messageID)
    try {
      const cancelled = await cancelPendingPrompt(conn.http, {
        directory,
        sessionID: props.sessionID,
        messageID,
      })
      if (!cancelled) {
        await serverSync().nativeMessages.load(props.sessionID)
        kickPendingPrompts()
        return
      }
      setPending((items) => items.filter((item) => item.id !== messageID))
      serverSync().nativeMessages.forget(props.sessionID, messageID)
      if (edit && row) props.onEditQueued?.(row.id, row.text)
    } catch (error) {
      showToast({
        title: "Could not cancel this queued message",
        description: error instanceof Error ? error.message : String(error),
        variant: "error",
      })
    }
  }
  const working = createMemo(() => {
    const list = stored()
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const message = list[i]!
      if (message.type === "assistant") return isInFlightAssistant(message)
    }
    return false
  })
  createEffect(() => {
    const directory = server.current?.http ? sessionDirectory() : undefined
    const conn = server.current
    if (!conn || !directory) return
    pendingPromptsKick()
    const repeat = working() || pending().length > 0
    onCleanup(
      startPendingPoll({
        repeat,
        fetch: async () => {
          const rows = await fetchPendingPrompts(conn.http, { directory, sessionID: props.sessionID }).catch(() =>
            pending(),
          )
          const next = new Set(rows.map((row) => row.id))
          const disappeared = pending().some((row) => !next.has(row.id))
          if (disappeared) await serverSync().nativeMessages.load(props.sessionID)
          return rows
        },
        update: updatePending,
      }),
    )
  })

  let scroller: HTMLDivElement | undefined
  let content: HTMLDivElement | undefined
  const initialPosition = viewport?.ready() ? viewport.read() : undefined
  const [pinned, setPinned] = createSignal(viewport?.ready() === false ? false : !initialPosition)
  let viewportInitialized = false
  let restoreFrame: number | undefined
  let pinController: ReturnType<typeof createBottomPinController> | undefined
  let pendingRestore: { y: number; anchor?: { id: string; offset: number } } | undefined = initialPosition
    ? { y: initialPosition.y, ...(initialPosition.anchor ? { anchor: initialPosition.anchor } : {}) }
    : undefined
  let contentHighWater = 0
  const stick = () => {
    pinController?.stick()
  }
  const scrollToBottom = () => {
    pendingRestore = undefined
    if (pinController) pinController.scrollToBottom()
    else setPinned(true)
  }

  const captureAnchor = (root: HTMLElement) => {
    const box = root.getBoundingClientRect()
    const rows = [...root.querySelectorAll<HTMLElement>("[data-message-id]")]
    const row = rows.findLast((item) => item.getBoundingClientRect().top <= box.top) ?? rows[0]
    if (!row?.dataset.messageId) return
    return { id: row.dataset.messageId, offset: box.top - row.getBoundingClientRect().top }
  }

  const saveViewport = (position = { y: scroller?.scrollTop ?? 0, pinned: pinned() }) => {
    if (!viewportInitialized || !viewport?.ready()) return
    const root = scroller
    if (root) contentHighWater = Math.max(contentHighWater, root.scrollHeight)
    if (position.pinned) {
      pendingRestore = undefined
      viewport.write(undefined)
      return
    }
    if (pendingRestore) return
    if (root && root.scrollHeight < contentHighWater - 200) return
    pendingRestore = undefined
    viewport.write(
      position.pinned
        ? undefined
        : {
            y: position.y,
            ...(scroller ? { anchor: captureAnchor(scroller) } : {}),
          },
    )
  }

  const applySavedViewport = (saved: NonNullable<ReturnType<NativeTimelineViewport["read"]>>) => {
    const root = scroller
    if (!root) return false
    contentHighWater = Math.max(contentHighWater, root.scrollHeight)
    const row = saved.anchor
      ? [...root.querySelectorAll<HTMLElement>("[data-message-id]")].find(
          (item) => item.dataset.messageId === saved.anchor?.id,
        )
      : undefined
    if (!row || !saved.anchor) {
      if (root.scrollHeight < saved.y + root.clientHeight) return false
      root.scrollTop = saved.y
      return Math.abs(root.scrollTop - saved.y) <= 2
    }
    const box = root.getBoundingClientRect()
    const rect = row.getBoundingClientRect()
    root.scrollTop = Math.max(0, root.scrollTop + rect.top - box.top + saved.anchor.offset)
    return true
  }

  const restoreViewport = () => {
    if (viewportInitialized || !pinController) return
    if (!viewport) {
      viewportInitialized = true
      scrollToBottom()
      return
    }
    if (!viewport.ready()) return
    viewportInitialized = true
    const saved = viewport.read()
    if (!saved) {
      scrollToBottom()
      return
    }
    if (messages().length === 0) {
      viewport.write(undefined)
      scrollToBottom()
      return
    }

    pendingRestore = { y: saved.y, ...(saved.anchor ? { anchor: saved.anchor } : {}) }
    setPinned(false)
    applySavedViewport(saved)
    restoreFrame = requestAnimationFrame(() => {
      restoreFrame = undefined
      if (!pinned() && pendingRestore) {
        if (applySavedViewport(saved)) pendingRestore = undefined
      }
    })
  }

  const cancelViewportRestore = () => {
    pendingRestore = undefined
    if (restoreFrame === undefined) return
    cancelAnimationFrame(restoreFrame)
    restoreFrame = undefined
  }

  createEffect(() => {
    viewport?.ready()
    restoreViewport()
  })

  const navigateUser = (offset: number) => {
    cancelViewportRestore()
    const root = scroller
    if (!root) return
    const rows = [...root.querySelectorAll<HTMLElement>("[data-slot='native-user']:not([data-queued])")]
    if (!rows.length) return
    const box = root.getBoundingClientRect()
    const line = box.top + 100
    const hit = rows.findIndex((row) => {
      const rect = row.getBoundingClientRect()
      return rect.top <= line && rect.bottom >= line
    })
    const before = rows.findLastIndex((row) => row.getBoundingClientRect().top <= line)
    const current = hit >= 0 ? hit : before >= 0 ? before : rows.length
    const target = navigationTargetIndex(current, rows.length, offset)
    if (target === undefined) return
    if (target === rows.length) {
      scrollToBottom()
      return
    }
    const row = rows[target]
    if (!row) return
    setPinned(false)
    const rect = row.getBoundingClientRect()
    root.scrollTo({ top: Math.max(0, rect.top - box.top + root.scrollTop), behavior: "auto" })
  }

  const scrollToUser = (messageID: string | undefined) => {
    cancelViewportRestore()
    if (!messageID) {
      scrollToBottom()
      return
    }
    const root = scroller
    if (!root) return
    const row = [...root.querySelectorAll<HTMLElement>("[data-message-id]")].find(
      (item) => item.dataset.messageId === messageID,
    )
    if (!row) return
    setPinned(false)
    const box = root.getBoundingClientRect()
    const rect = row.getBoundingClientRect()
    root.scrollTo({ top: Math.max(0, rect.top - box.top + root.scrollTop), behavior: "auto" })
  }

  let prevWorking: { sid: string; working: boolean } | undefined
  createEffect(() => {
    const sid = props.sessionID
    if (!sid) {
      prevWorking = undefined
      return
    }
    const working = serverSync().session.data.session_working(sid)
    if (prevWorking?.sid === sid && prevWorking.working && !working) {
      void serverSync()
        .nativeMessages.load(sid)
        .catch(() => {})
    }
    prevWorking = { sid, working }
  })

  createEffect(() => {
    messages().length
    if (scroller) contentHighWater = Math.max(contentHighWater, scroller.scrollHeight)
    if (pinned()) {
      stick()
      return
    }
    if (pendingRestore && viewport?.ready()) {
      const saved = viewport.read()
      if (!saved) {
        pendingRestore = undefined
        return
      }
      if (applySavedViewport(saved)) pendingRestore = undefined
      return
    }
    if (pendingRestore || !viewport?.ready()) return
    const saved = viewport.read()
    const root = scroller
    if (!saved || !root) return
    if (root.scrollHeight < saved.y + root.clientHeight) return
    if (Math.abs(root.scrollTop - saved.y) > 50) applySavedViewport(saved)
  })

  onMount(() => {
    props.setController?.({ navigateUser, scrollToUser, scrollToBottom })
    onCleanup(() => props.setController?.(undefined))
    if (!content || !scroller) return
    pinController = createBottomPinController({
      scroller,
      content,
      pinned,
      setPinned,
      onPositionChange: saveViewport,
      onUserIntent: cancelViewportRestore,
    })
    restoreViewport()
    onCleanup(() => {
      saveViewport()
      if (restoreFrame !== undefined) cancelAnimationFrame(restoreFrame)
      pinController?.dispose()
      pinController = undefined
    })
  })

  return (
    <div style={{ position: "relative", height: "100%" }} data-component="native-timeline-wrap">
      <Show when={feltNow()}>
        {(emotion) => (
          <EmotionCapsule
            emotion={Emotion.byId(emotion())?.name ?? emotion()}
            title={language.t(feelsAffect() ? "session.emotion.capsule.felt" : "session.emotion.capsule", {
              emotion: Emotion.byId(emotion())?.name ?? emotion(),
            })}
            face={feltFace()}
            beat={feltBeat()}
          />
        )}
      </Show>
      {/* 🔴 **DO NOT SET `overflow-anchor: none` HERE.** It is the obvious hardening — the browser
          moving `scrollTop` on its own sounds like something a pin-to-bottom chat should forbid —
          and measuring it in a real Chromium on 2026-09-04 showed it does the exact opposite.

          The case is content ABOVE the viewport growing while the reader is pinned at the bottom (a
          turn expanding, a reconcile inserting rows). Four configurations, same content, nobody
          scrolling, `scrollTop` starting at 894 of a 1110px transcript that grows to 2273:

            · anchoring ON  + ResizeObserver  →  top 2057, gap 0,    pinned   ← what ships
            · anchoring ON  + no observer     →  top 2057, gap 0,    pinned
            · anchoring OFF + ResizeObserver  →  top  894, gap 1163, UNPINNED
            · anchoring OFF + no observer     →  top  894, gap 1163, and ZERO scroll events

          Scroll anchoring is what holds the pin, not the observer — the second row proves it alone.
          Turning it off manufactures the very fault it looks like it prevents, and the fourth row is
          why it would be so hard to find afterwards: `scrollTop` never changes, so no scroll event
          fires and nothing in this file can notice the drift.

          The `overflow-anchor: none` that used to sit in `session-ui/src/components/session-turn.css`
          was not a counter-example either. That sheet WAS imported and did ship — through
          `styles/index.css`, which is the part a search for `.tsx` imports misses — but no component
          ever set the `data-component` every one of its rules was scoped under, so not a single one
          could match. It is deleted now. Citing it as precedent is what nearly put this rule in:
          a stylesheet with no reachable selector still reads exactly like a decision somebody made
          on purpose. */}
      {/* ⚠️ `overflow-x-hidden` is load-bearing, not decoration. `overflow-y-auto` alone computes
          `overflow-x: auto` (the other axis may not stay `visible`), so ONE unbreakable line in a
          message — an OS path in a permission-denied notice was the observed case — drew a
          horizontal scrollbar across the whole chat. NovaClaw runs on phones, so the chat must
          narrow its content to the viewport instead; the transcript's own rules make that content
          wrap (`native-transcript.css`), and this clips any residue that still would not. */}
      <div
        ref={(el) => (scroller = el)}
        class="h-full overflow-y-auto overflow-x-hidden"
        data-component="native-timeline"
      >
        <div ref={(el) => (content = el)}>
          <NativeTranscript
            messages={messages()}
            foldStateKey={props.sessionID}
            itemStats={measuresItems() ? itemStats() : undefined}
            directory={props.directory}
            liveGeneratedTokens={serverSync().session.data.session_live(props.sessionID)?.approxTokens}
            maxToolTimeoutMs={props.maxToolTimeoutMs}
            executionOpen={props.executionOpen ?? (reconciling() ? true : undefined)}
            waitLabel={waitLabel()}
            reasoningFold={human() ? "open" : reasoningFold()}
            toolFold={human() ? "open" : toolFold()}
            agentName={(agentID) => agentNames().get(agentID)}
            onReplyColleague={human() ? replyColleague : undefined}
            showCommandTiming={settings.appearance.commandTiming()}
            developer={expertise.level() === "developer"}
            pending={pending()}
            onRevert={props.onRevert}
            onRetry={props.onRetry}
            onChooseModel={props.onChooseModel}
            onUnpinDevice={props.onUnpinDevice}
            onStopCommand={props.onStopCommand}
            onSpeak={
              novaGarb.can("speak")
                ? (messageID, text) =>
                    voiceStation.listen(messageID, text, {
                      voice: voiceName(),
                      style: voiceStyle(),
                      ...(emotional()
                        ? { emotion: () => (feelsAffect() ? affectFace() : emotionFor(messages(), messageID, text)) }
                        : {}),
                    })
                : undefined
            }
            speakingMessageID={voiceStation.speaking()}
            onLike={human() ? undefined : likeMessage}
            shown={voiceStation.shown}
            onCancelQueued={(messageID) => cancelQueued(messageID)}
            onEditQueued={(messageID) => cancelQueued(messageID, true)}
            status={serverSync().session.data.session_status[props.sessionID]}
          />
        </div>
      </div>
      <Show when={!pinned()}>
        <button
          type="button"
          aria-label="Scroll to latest"
          data-slot="native-scroll-bottom"
          onClick={scrollToBottom}
          style={{
            position: "absolute",
            bottom: "1rem",
            left: "50%",
            transform: "translateX(-50%)",
            "z-index": "10",
            display: "grid",
            "place-items": "center",
            width: "2.25rem",
            height: "2.25rem",
            "border-radius": "9999px",
            cursor: "pointer",
            "font-size": "1.1rem",
            "line-height": "1",
            background: "var(--v2-background-bg-layer-02)",
            border: "1px solid var(--v2-border-border-muted)",
            color: "var(--v2-text-text-base)",
            "box-shadow": "0 2px 8px rgba(0, 0, 0, 0.25)",
          }}
        >
          ↓
        </button>
      </Show>
    </div>
  )
}
