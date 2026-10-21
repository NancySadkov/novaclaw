import { For, Show, createMemo, createResource, createSignal, type Component } from "solid-js"
import { useDialog } from "@novaclaw/ui/context/dialog"
import { useGlobal } from "@/context/global"
import { useLanguage } from "@/context/language"
import { useConfirm } from "@/components/dialog-confirm"
import { showToast } from "@/utils/toast"
import { failureDescription } from "@/utils/failure-copy"
import { useServer } from "@/context/server"
import { useServerSync } from "@/context/server-sync"
import { instanceDiagnosis, type DiagnosisSignal, type DiagnosisStatus } from "@/utils/resource-api"
import { shellStatus } from "@/utils/fs-api"
import { ConfinementRows, type ShellStatusWithJail } from "./confinement"
import { SettingsListV2 } from "./parts/list"
import { SettingsRowV2 } from "./parts/row"
import { NotificationRowsV2, RECENT_NOTIFICATIONS_LIMIT } from "./notifications-list"
import { DialogNotifications } from "./dialog-notifications"
import { scopedDirectory } from "@/utils/routing-directory"
import { useNotification } from "@/context/notification"
import { usePlatform } from "@/context/platform"
import { fetchInstanceDiagnostics } from "@/utils/diagnostic-export"


const MARK: Record<DiagnosisStatus, string> = {
  problem: "text-v2-state-fg-danger",
  warning: "text-v2-state-fg-warning",
  unknown: "text-v2-text-text-muted",
  ok: "text-v2-text-text-muted",
}

const GLYPH: Record<DiagnosisStatus, string> = {
  problem: "!",
  warning: "!",
  unknown: "?",
  ok: "OK",
}

export const NovaHealthBoard: Component = () => {
  const language = useLanguage()
  const server = useServer()
  const global = useGlobal()
  const sync = useServerSync()
  const notifications = useNotification()
  const platform = usePlatform()
  const connection = createMemo(() => server.current ?? global.servers.list()[0])
  const [probe, setProbe] = createSignal(false)
  const [diagnosis, actions] = createResource(
    () => {
      const conn = connection()
      return conn ? { conn, probe: probe() } : undefined
    },
    (input) => instanceDiagnosis(input.conn.http, { probe: input.probe }).catch(() => undefined),
  )

  const unreachable = createMemo(
    () => diagnosis.state === "errored" || (diagnosis.state === "ready" && diagnosis() === undefined),
  )

  const confirm = useConfirm()
  const dialog = useDialog()
  const [exporting, setExporting] = createSignal(false)

  const exportLogs = async () => {
    const conn = connection()
    if (!conn || !platform.exportDebugLogs) return
    setExporting(true)
    try {
      const diagnostics = await fetchInstanceDiagnostics(conn.http).catch(() => undefined)
      await platform.exportDebugLogs(diagnostics)
      showToast({ variant: "success", title: language.t("settings.health.logs.exported") })
    } catch (error) {
      showToast({
        variant: "error",
        title: language.t("settings.health.logs.failed"),
        description: failureDescription(error),
      })
    } finally {
      setExporting(false)
    }
  }

  const confinementDir = createMemo(() => scopedDirectory(sync().data.path))
  const [shell] = createResource(
    () => {
      const conn = connection()
      const dir = confinementDir()
      return conn && dir ? { conn, dir } : undefined
    },
    ({ conn, dir }) =>
      shellStatus(conn.http, { directory: dir })
        .then((value) => value as ShellStatusWithJail)
        .catch(() => undefined),
  )

  return (
    <section class="flex flex-col gap-2" data-slot="nova-health">
      <div>
        <h3 class="settings-v2-section-title">{language.t("settings.health.title")}</h3>
        <p class="settings-v2-tab-description">
          <Show when={!diagnosis.loading} fallback={language.t("settings.health.checking")}>
            <Show when={!unreachable()} fallback={language.t("settings.health.unreachable")}>
              {diagnosis()?.headline}
            </Show>
          </Show>
        </p>
      </div>

      <SettingsListV2>
        <For each={diagnosis()?.signals ?? []}>
          {(signal: DiagnosisSignal) => (
            <SettingsRowV2
              title={signal.label}
              description={[signal.detail, signal.action].filter(Boolean).join(" ")}
            >
              <span class={`select-text text-[12px] ${MARK[signal.status]}`} data-status={signal.status}>
                {GLYPH[signal.status]}
              </span>
            </SettingsRowV2>
          )}
        </For>

        {/* Confinement, folded in (owner, 2026-08-19). It is a reading of the user's own machine
            with no control attached, which makes it a finding rather than a setting — so it renders
            as rows of this report, in this same list, instead of as a section of its own in General.
            It goes AFTER the server's signals deliberately: those answer "is this instance working",
            this answers "how boxed in is what it runs", and the second is only interesting once the
            first is. See `confinement.tsx` for what each arm may and may not claim. */}
        <ConfinementRows status={shell.latest} loading={shell.loading} />
      </SettingsListV2>

      <div class="flex gap-3">
        <button type="button" class="settings-v2-tab-description underline" onClick={() => void actions.refetch()}>
          {language.t("settings.health.recheck")}
        </button>
        {/* Separate from "Check again" ON PURPOSE, and worded so the cost is visible before the
            click: this is the only control on the screen that leaves the machine. */}
        <button
          type="button"
          class="settings-v2-tab-description underline"
          onClick={() => {
            setProbe(true)
            void actions.refetch()
          }}
        >
          {language.t("settings.health.testProvider")}
        </button>
      </div>

      <div class="mt-4 flex items-center justify-between gap-3">
        <div>
          <h3 class="settings-v2-section-title">{language.t("settings.health.notifications.title")}</h3>
          <p class="settings-v2-tab-description">{language.t("settings.health.notifications.description")}</p>
        </div>
        <div class="flex shrink-0 items-center gap-4">
          <button
            type="button"
            data-action="settings-notifications-all"
            class="settings-v2-tab-description underline"
            onClick={() => dialog.push(() => <DialogNotifications />)}
          >
            {language.t("settings.health.notifications.all")}
          </button>
          <Show when={platform.exportDebugLogs}>
            <button
              type="button"
              class="settings-v2-tab-description shrink-0 underline disabled:opacity-60"
              disabled={exporting()}
              onClick={() => void exportLogs()}
            >
              {exporting() ? language.t("settings.health.logs.exporting") : language.t("settings.health.logs.export")}
            </button>
          </Show>
        </div>
      </div>
      <NotificationRowsV2 entries={notifications.history.recent()} limit={RECENT_NOTIFICATIONS_LIMIT} />
    </section>
  )
}
