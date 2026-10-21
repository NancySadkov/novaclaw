import { Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js"
import { useGlobal } from "@/context/global"
import { useLanguage, type TranslationKey } from "@/context/language"
import { usePlatform } from "@/context/platform"
import { useSupervisorPhase } from "@/hooks/use-supervisor-phase"
import { useServer } from "@/context/server"
import type { ServerStreamStatus } from "@/context/server-sdk"
import { reportBootPhase } from "@/utils/boot-phase"

const SHOW_AFTER_MS = 2_000
const STILL_TRYING_AFTER_MS = 15_000
const RESTORED_FLASH_MS = 1_500
const TROUBLE = new Set<ServerStreamStatus>(["connecting", "reconnecting"])

export type BannerMode = "hidden" | "reconnecting" | "still-trying" | "restored" | "stopped"

export function supervisorReasonKey(reason: string): TranslationKey | undefined {
  if (reason === "crash") return "app.connection.reason.crash"
  if (reason === "unresponsive") return "app.connection.reason.unresponsive"
  if (reason === "start-failed") return "app.connection.reason.startFailed"
}

export function bannerMode(input: {
  readonly stream: ServerStreamStatus
  readonly visible: boolean
  readonly longOutage: boolean
  readonly restored: boolean
  readonly supervisorGaveUp: boolean
}): BannerMode {
  if (input.supervisorGaveUp && input.stream !== "connected") return "stopped"
  if (input.visible) return input.longOutage ? "still-trying" : "reconnecting"
  if (input.restored) return "restored"
  return "hidden"
}

export function ConnectionBanner() {
  const global = useGlobal()
  const server = useServer()
  const platform = usePlatform()
  const language = useLanguage()

  const status = createMemo<ServerStreamStatus>(() => {
    const conn = server.current
    if (!conn) return "idle"
    return global.ensureServerCtx(conn).sdk.streamStatus()
  })

  const [visible, setVisible] = createSignal(false)
  const [longOutage, setLongOutage] = createSignal(false)
  const [restored, setRestored] = createSignal(false)
  const { phase, gaveUp } = useSupervisorPhase()
  const [lastRestartReason, setLastRestartReason] = createSignal<string>()
  createEffect(
    on(phase, (current) => {
      if (current?.phase === "restarting" || current?.phase === "gave-up") setLastRestartReason(current.reason)
    }),
  )
  createEffect(
    on(status, (current) => {
      if (current === "connected") {
        setLastRestartReason(undefined)
        reportBootPhase("client-connected")
      }
    }),
  )
  const restartReason = createMemo(() => {
    return supervisorReasonKey(lastRestartReason() ?? "")
  })
  const [repairing, setRepairing] = createSignal(false)
  let showTimer: ReturnType<typeof setTimeout> | undefined
  let escalateTimer: ReturnType<typeof setTimeout> | undefined
  let flashTimer: ReturnType<typeof setTimeout> | undefined
  const clearTroubleTimers = () => {
    if (showTimer) clearTimeout(showTimer)
    if (escalateTimer) clearTimeout(escalateTimer)
    showTimer = undefined
    escalateTimer = undefined
  }

  const mode = createMemo(() =>
    bannerMode({
      stream: status(),
      visible: visible(),
      longOutage: longOutage(),
      restored: restored(),
      supervisorGaveUp: gaveUp(),
    }),
  )

  createEffect(
    on(status, (s) => {
      if (TROUBLE.has(s)) {
        if (!visible() && !showTimer)
          showTimer = setTimeout(() => {
            showTimer = undefined
            setVisible(true)
          }, SHOW_AFTER_MS)
        if (!escalateTimer && !longOutage())
          escalateTimer = setTimeout(() => {
            escalateTimer = undefined
            setLongOutage(true)
          }, STILL_TRYING_AFTER_MS)
        return
      }
      clearTroubleTimers()
      if (s === "connected" && visible()) {
        setRestored(true)
        if (flashTimer) clearTimeout(flashTimer)
        flashTimer = setTimeout(() => setRestored(false), RESTORED_FLASH_MS)
      }
      setVisible(false)
      setLongOutage(false)
    }),
  )

  createEffect(
    on(gaveUp, (over) => {
      if (!over) return
      clearTroubleTimers()
      setVisible(true)
      setLongOutage(false)
    }),
  )

  onCleanup(() => {
    clearTroubleTimers()
    if (flashTimer) clearTimeout(flashTimer)
  })

  const repair = () => {
    if (repairing()) return
    setRepairing(true)
    void platform.restart().catch(() => setRepairing(false))
  }

  return (
    <Show when={mode() !== "hidden"}>
      <div
        class="fixed top-3 left-1/2 -translate-x-1/2 z-100 select-none"
        classList={{
          "pointer-events-none": mode() !== "stopped",
          "pointer-events-auto": mode() === "stopped",
        }}
      >
        <div class="flex flex-col items-center gap-0.5 px-4 py-2 rounded-lg bg-surface-base shadow-lg border border-border-weak-base text-center">
          <Show when={mode() === "stopped"}>
            <span class="text-12-regular text-text-strong">{language.t("app.connection.stopped.title")}</span>
            <Show when={restartReason()}>
              <span class="text-12-regular text-text-weak max-w-80">{language.t(restartReason()!)}</span>
            </Show>
            <span class="text-12-regular text-text-weak max-w-80">
              {language.t("app.connection.stopped.description")}
            </span>
            <button
              type="button"
              class="mt-1.5 px-3 py-1 rounded-md text-12-regular bg-surface-strong text-text-strong border border-border-weak-base hover:bg-surface-hover disabled:opacity-60"
              disabled={repairing()}
              onClick={repair}
            >
              {language.t(repairing() ? "app.connection.stopped.restarting" : "app.connection.stopped.restart")}
            </button>
          </Show>
          <Show when={mode() === "reconnecting" || mode() === "still-trying"}>
            <span class="text-12-regular text-text-strong">{language.t("app.connection.reconnecting")}</span>
            <Show when={restartReason()}>
              <span class="text-12-regular text-text-weak max-w-80">{language.t(restartReason()!)}</span>
            </Show>
            <Show when={mode() === "still-trying"}>
              <span class="text-12-regular text-text-weak">{language.t("app.connection.stillTrying")}</span>
            </Show>
          </Show>
          <Show when={mode() === "restored"}>
            <span class="text-12-regular text-text-base">{language.t("app.connection.restored")}</span>
          </Show>
        </div>
      </div>
    </Show>
  )
}
