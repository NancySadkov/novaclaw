import { createEffect, createRoot, createSignal, onCleanup, onMount } from "solid-js"
import { useGlobal } from "@/context/global"
import { useLanguage } from "@/context/language"
import { useServer } from "@/context/server"
import { useServerSync } from "@/context/server-sync"
import { instanceFetch } from "@/utils/instance-fetch"
import { novaGarbSpeak } from "@/utils/novagarb-api"
import { useNovaGarbStatus } from "@/utils/novagarb-status"
import {
  createReplyVoice,
  emotionFor,
  mayVoice,
  newSpeech,
  shownText,
  writtenAt,
  type Shown,
  type SpeechCursor,
  type SpeechRequest,
  type SpokenCandidate,
} from "@/utils/reply-voice"
import { showToast } from "@/utils/toast"

type Transport = (request: SpeechRequest, signal: AbortSignal) => Promise<Blob>

let transport: Transport | undefined
let report: ((error: unknown) => void) | undefined

const [openSession, setOpenSession] = createSignal<string | undefined>()

export const windowOnScreen = (): boolean => (typeof document === "undefined" ? true : document.visibilityState === "visible")

const [onScreen, setOnScreen] = createSignal(windowOnScreen())

const OUT_OF_VIEW_GRACE_MS = 2_000
const HOLD_MS = 4_000
const HOLD_RENEW_MS = 1_000

const voiced = new Map<string, string>()
const unvoiced = new Set<string>()
const released = new Set<string>()
const delivered = new Map<string, number>()
const [revision, setRevision] = createSignal(0)
const changed = () => setRevision((count) => count + 1)
const release = (messageID: string) => {
  if (released.has(messageID) || !voiced.has(messageID)) return
  released.add(messageID)
  changed()
}

const voice = createRoot(() =>
  createReplyVoice({
    speak: (request, signal) =>
      transport ? transport(request, signal) : Promise.reject(new Error("The connection to the instance is not ready.")),
    onError: (error) => report?.(error),
  }),
)

export const voiceStation = {
  speaking: voice.speaking,
  stop: voice.stop,
  /** Stop reading this session aloud: what clearing its chat or stopping its agent must also do. */
  stopSession: (sessionID: string) => voice.stop(sessionID),
  showSession: (sessionID: string) => {
    setOpenSession(sessionID)
    return () => setOpenSession((current) => (current === sessionID ? undefined : current))
  },
  listen: (
    messageID: string,
    text: string,
    delivery: { readonly voice?: string; readonly style?: string; readonly emotion?: () => string | undefined },
  ) => voice.toggle(messageID, text, delivery),
  shown: (messageID: string, part: number, text: string): Shown => {
    revision()
    if (!voiced.has(messageID) || released.has(messageID)) return { text, pending: false }
    return shownText(text, delivered.get(`${messageID}:${part}`) ?? 0)
  },
}

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined

export function VoiceStation() {
  const serverSync = useServerSync()
  const server = useServer()
  const global = useGlobal()
  const language = useLanguage()
  const novaGarb = useNovaGarbStatus()

  const startedAt = Date.now()
  const cursors = new Map<string, SpeechCursor>()
  const cursorOf = (sessionID: string): SpeechCursor => {
    const known = cursors.get(sessionID)
    if (known) return known
    const fresh: SpeechCursor = new Map()
    cursors.set(sessionID, fresh)
    return fresh
  }
  const settingsOf = (sessionID: string): Record<string, unknown> | undefined => {
    const agent = serverSync().session.get(sessionID)?.agent
    const connection = server.current
    if (!connection || agent === undefined) return undefined
    return global
      .ensureServerCtx(connection)
      .agents.list()
      .find((item) => item.id === agent)?.config as Record<string, unknown> | undefined
  }
  const allowed = (sessionID: string): boolean => {
    const settings = settingsOf(sessionID)
    return (
      novaGarb.can("speak") &&
      mayVoice({
        voice: settings?.["voice"] === true,
        always: settings?.["voiceAlways"] === true,
        tabOpen: openSession() === sessionID,
        windowOnScreen: onScreen() || windowOnScreen(),
      })
    )
  }

  onMount(() => {
    transport = (request, signal) => {
      const connection = server.current
      if (!connection) return Promise.reject(new Error(language.t("session.voice.failed")))
      return novaGarbSpeak(connection.http, request, signal)
    }
    report = (error) =>
      showToast({
        variant: "error",
        title: language.t("session.voice.failed"),
        description: error instanceof Error ? error.message : String(error),
      })
    const look = () => setOnScreen(windowOnScreen())
    look()
    document.addEventListener("visibilitychange", look)
    window.addEventListener("focus", look)
    const poll = setInterval(look, 1_000)
    onCleanup(() => {
      clearInterval(poll)
      document.removeEventListener("visibilitychange", look)
      window.removeEventListener("focus", look)
      transport = undefined
      report = undefined
      voice.stop()
    })
  })

  createEffect(() => {
    const store = serverSync().nativeMessages
    for (const sessionID of store.sessions()) {
      const messages = (store.messages(sessionID) ?? []) as readonly (SpokenCandidate & { time?: { created?: unknown } })[]
      const speaking = allowed(sessionID)
      for (const message of messages)
        if (message.type === "assistant" && writtenAt(message) >= startedAt && !voiced.has(message.id) && !unvoiced.has(message.id))
          if (speaking) {
            voiced.set(message.id, sessionID)
            changed()
          } else unvoiced.add(message.id)
      const written = newSpeech(messages, startedAt, cursorOf(sessionID)).filter(
        (chunk) => voiced.has(chunk.id) && !released.has(chunk.id),
      )
      if (written.length === 0) continue
      const settings = settingsOf(sessionID)
      const emotional = settings?.["voiceEmotional"] !== false
      holdNow(sessionID)
      for (const chunk of written) {
        const key = chunk.part === undefined ? undefined : `${chunk.id}:${chunk.part}`
        void voice.enqueue(chunk.id, chunk.text, {
          voice: text(settings?.["voiceName"]),
          style: text(settings?.["voiceStyle"]),
          group: sessionID,
          started: () => {
            if (key === undefined || chunk.end === undefined) return
            delivered.set(key, Math.max(delivered.get(key) ?? 0, chunk.end))
            changed()
          },
          dropped: () => release(chunk.id),
          ...(emotional
            ? {
                emotion: () =>
                  emotionFor(
                    (serverSync().nativeMessages.messages(sessionID) ?? []) as readonly SpokenCandidate[],
                    chunk.id,
                    chunk.text,
                  ),
              }
            : {}),
        })
      }
    }
  })

  const heldAt = new Map<string, number>()
  const sendHold = (sessionID: string, ms: number) => {
    const connection = server.current
    const directory = (serverSync().session.get(sessionID) as { location?: { directory?: string } } | undefined)?.location?.directory
    if (!connection?.http) return
    void instanceFetch(connection.http, {
      route: `api/session/${encodeURIComponent(sessionID)}/voice-hold`,
      method: "POST",
      body: { ms },
      ...(directory ? { directory, directoryVia: "header" as const } : {}),
      timeoutMs: 5_000,
    }).catch(() => undefined)
  }
  const holdNow = (sessionID: string, now = Date.now()) => {
    if (now - (heldAt.get(sessionID) ?? 0) < HOLD_RENEW_MS) return
    heldAt.set(sessionID, now)
    sendHold(sessionID, HOLD_MS)
  }
  const renewHolds = (now: number) => {
    const busy = voice.busyGroups()
    for (const sessionID of busy) holdNow(sessionID, now)
    for (const sessionID of [...heldAt.keys()])
      if (!busy.has(sessionID)) {
        heldAt.delete(sessionID)
        sendHold(sessionID, 0)
      }
  }
  const outOfViewSince = new Map<string, number>()
  const longOutOfView = (sessionID: string, now: number): boolean => {
    if (allowed(sessionID)) {
      outOfViewSince.delete(sessionID)
      return false
    }
    const since = outOfViewSince.get(sessionID) ?? now
    outOfViewSince.set(sessionID, since)
    return now - since >= OUT_OF_VIEW_GRACE_MS
  }
  onMount(() => {
    const guard = setInterval(() => {
      const now = Date.now()
      renewHolds(now)
      const speakingIn = voice.speaking() === undefined ? undefined : voice.speakingGroup()
      if (speakingIn !== undefined && longOutOfView(speakingIn, now)) voice.stop()
      for (const [messageID, sessionID] of voiced)
        if (!released.has(messageID) && longOutOfView(sessionID, now)) release(messageID)
    }, 500)
    onCleanup(() => {
      clearInterval(guard)
      for (const sessionID of heldAt.keys()) sendHold(sessionID, 0)
      heldAt.clear()
    })
  })

  return null
}
