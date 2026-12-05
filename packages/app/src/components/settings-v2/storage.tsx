import { For, Show, createMemo, type Component } from "solid-js"
import { ButtonV2 } from "@novaclaw/ui/v2/button-v2"
import { SelectV2 } from "@novaclaw/ui/v2/select-v2"
import { Icon } from "@novaclaw/ui/v2/icon"
import { LogBounds } from "@novaclaw/core/observability/log-bounds"
import { LogSettings } from "@novaclaw/core/observability/log-settings"
import { DEFAULT_DATABASE_MIB, DEFAULT_PRUNE_HOURS } from "@novaclaw/core/config/storage"
import { useLanguage } from "@/context/language"
import { useExpertise } from "@/context/expertise"
import { usePlatform } from "@/context/platform"
import { useServerSync } from "@/context/server-sync"
import { showToast } from "@/utils/toast"
import { SettingsListV2 } from "./parts/list"
import { SettingsRowV2 } from "./parts/row"
import { InstanceResources } from "./instance-resources"
import { STORAGE_ENTRIES, type PathInfo } from "./storage-entries"
import { SettingsExplainV2 } from "./explain"


type LogLevel = "debug" | "info" | "warn" | "error"
interface LogConfig {
  level?: LogLevel
  retention_days?: number
  work_log_max_mb?: number
  subsystems?: Record<string, LogLevel | undefined>
}
const WORK_LOG = { mb: 256 }
interface DatabaseStorageConfig {
  max_database_mib?: number
  prune_interval_hours?: number
  worker_memory_limit_mib?: number
}

const WORKER_MEMORY_OPTIONS = [0, 1024, 2048, 3072, 4096, 6144, 8192] as const
const workerMemoryLabel = (mib: number) => (mib === 0 ? "Off" : mib < 1024 ? `${mib} MB` : `${mib / 1024} GB`)


export const SettingsStorageV2: Component = () => {
  const language = useLanguage()
  const platform = usePlatform()
  const sync = useServerSync()
  const expertise = useExpertise()

  const paths = (): PathInfo => (sync().data.path ?? {}) as PathInfo
  const logConfig = createMemo(() => ((sync().data.config as { log?: LogConfig } | undefined)?.log ?? {}) as LogConfig)
  const databaseConfig = createMemo(() => ((sync().data.config as { storage?: DatabaseStorageConfig } | undefined)?.storage ?? {}) as DatabaseStorageConfig)
  const saveDatabase = async (next: DatabaseStorageConfig) => {
    try {
      await sync().updateConfig({ storage: next } as never)
    } catch (error) {
      showToast({ title: "Could not save storage settings", description: error instanceof Error ? error.message : String(error) })
    }
  }
  const levelOptions = createMemo(() =>
    (["debug", "info", "warn", "error"] as const).map((value) => ({
      id: value,
      value,
      label: language.t(`settings.storage.logs.level.${value}`),
    })),
  )
  const retentionOptions = createMemo(() =>
    [7, 30, 90, 180, 365].map((value) => ({
      id: String(value),
      value,
      label: language.t("settings.storage.logs.retention.days", { days: value }),
    })),
  )
  const workLogOptions = createMemo(() =>
    [16, 64, 128, 256, 512, 1024, 2048, 4096].map((value) => ({
      id: String(value),
      value,
      label: value < 1024 ? `${value} MB` : `${value / 1024} GB`,
    })),
  )
  const saveLog = async (next: LogConfig) => {
    try {
      await sync().updateConfig({ log: next } as never)
    } catch (error) {
      showToast({
        title: language.t("settings.storage.logs.saveFailed"),
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const copy = (value: string) => {
    void navigator.clipboard
      .writeText(value)
      .then(() => showToast({ title: language.t("settings.storage.copied") }))
      .catch(() => showToast({ title: language.t("settings.storage.copyFailed"), description: value }))
  }

  const canOpen = () => typeof platform.openPath === "function"
  const open = (value: string) => {
    void platform
      .openPath?.(value)
      ?.catch?.(() => showToast({ title: language.t("settings.storage.openFailed"), description: value }))
  }

  return (
    <>
      <div class="settings-v2-tab-header">
        <h2 class="settings-v2-tab-title">{language.t("settings.storage.title")}</h2>
        <p class="settings-v2-tab-description">{language.t("settings.storage.description")}</p>
      </div>

      <div class="settings-v2-tab-body">
        <InstanceResources />

        <div>
          <h3 class="settings-v2-section-title">Database</h3>
          <p class="settings-v2-tab-description">Keep agents and chats. Reclaim repeated history when storage grows.</p>
        </div>
        <SettingsListV2>
          <SettingsRowV2 title="Size budget" description="Over this size, cleanup runs every 15 minutes. Freed space is reused by new history.">
            <SelectV2
              appearance="inline"
              data-action="settings-database-budget"
              options={[512, 1024, 2048, 4096, 8192, 16384, 32768].map((value) => ({ id: String(value), value, label: value < 1024 ? `${value} MB` : `${value / 1024} GB` }))}
              current={{ id: String(databaseConfig().max_database_mib ?? DEFAULT_DATABASE_MIB), value: databaseConfig().max_database_mib ?? DEFAULT_DATABASE_MIB, label: `${(databaseConfig().max_database_mib ?? DEFAULT_DATABASE_MIB) / 1024} GB` }}
              value={(option) => option.id}
              label={(option) => option.label}
              onSelect={(option) => { if (option) void saveDatabase({ ...databaseConfig(), max_database_mib: option.value }) }}
            />
          </SettingsRowV2>
          <SettingsRowV2 title="Cleanup interval" description="How often repeated history is reclaimed. Current chats and memories stay intact.">
            <SelectV2
              appearance="inline"
              data-action="settings-database-interval"
              options={[1, 2, 3, 6, 12, 24].map((value) => ({ id: String(value), value, label: `${value} ${value === 1 ? "hour" : "hours"}` }))}
              current={{ id: String(databaseConfig().prune_interval_hours ?? DEFAULT_PRUNE_HOURS), value: databaseConfig().prune_interval_hours ?? DEFAULT_PRUNE_HOURS, label: `${databaseConfig().prune_interval_hours ?? DEFAULT_PRUNE_HOURS} hours` }}
              value={(option) => option.id}
              label={(option) => option.label}
              onSelect={(option) => { if (option) void saveDatabase({ ...databaseConfig(), prune_interval_hours: option.value }) }}
            />
          </SettingsRowV2>
        </SettingsListV2>

        {/* ── Workers ─────────────────────────────────────────────────────────────────────────────
            The per-worker memory ceiling, OFF BY DEFAULT (owner ruling, 2026-10-04: *"RAM is not a
            reason to throttle an agent… We have OS virtual memory system to take care for the RAM"*).

            It leads with Off because the always-on default was the problem, not the answer: measured
            across the owner's own 85 production server logs it was the single most common cause of a
            dead session — 172 occurrences, workers committing 2014–3419 MiB (average 2550) against
            2012 MiB allowed, i.e. the line sat BELOW ordinary work. No single number fixes that here:
            several workers at that footprint do not fit a laptop, so the default stops guessing and an
            owner who wants a hard line sets one. */}
        <div>
          <h3 class="settings-v2-section-title">Workers</h3>
          <p class="settings-v2-tab-description">
            How much memory one agent's worker may use before it is stopped and its session recovered. Off by default —
            the operating system decides.
          </p>
        </div>
        <SettingsListV2>
          <SettingsRowV2
            title="Worker memory limit"
            description={
              "Off by default. When set, a worker that passes this is stopped and its session starts over, so set it only if this " +
              "machine must not page or if one agent needs containing. Below the limit nothing changes."
            }
            minLevel="advanced"
          >
            <SelectV2
              appearance="inline"
              data-action="settings-worker-memory-limit"
              options={WORKER_MEMORY_OPTIONS.map((value) => ({ id: String(value), value, label: workerMemoryLabel(value) }))}
              current={(() => {
                const value = databaseConfig().worker_memory_limit_mib ?? 0
                return { id: String(value), value, label: workerMemoryLabel(value) }
              })()}
              value={(option) => option.id}
              label={(option) => option.label}
              onSelect={(option) => {
                if (!option || option.value === (databaseConfig().worker_memory_limit_mib ?? 0)) return
                void saveDatabase({ ...databaseConfig(), worker_memory_limit_mib: option.value })
              }}
            />
          </SettingsRowV2>
        </SettingsListV2>

        <div>
          <h3 class="settings-v2-section-title">{language.t("settings.storage.locations.title")}</h3>
          <p class="settings-v2-tab-description">{language.t("settings.storage.locations.description")}</p>
        </div>

        {/* Only shown when the instance was pinned with --home: it changes what every row below means
            (one self-contained folder instead of the shared per-user locations), so it leads. */}
        <Show when={paths().instanceHome}>
          {(home) => (
            <SettingsListV2>
              <SettingsRowV2
                title={language.t("settings.storage.instanceHome")}
                description={
                  <>
                    {language.t("settings.storage.instanceHome.description")}
                    <SettingsExplainV2 label={language.t("settings.storage.instanceHome")}>
                      {language.t("settings.storage.instanceHome.description.more")}
                    </SettingsExplainV2>
                  </>
                }
              >
                <PathValue
                  value={home()}
                  onCopy={copy}
                  onOpen={canOpen() ? open : undefined}
                  copyLabel={language.t("settings.storage.copy")}
                  openLabel={language.t("settings.storage.open")}
                />
              </SettingsRowV2>
            </SettingsListV2>
          )}
        </Show>

        <SettingsListV2>
          <For each={STORAGE_ENTRIES}>
            {(entry) => (
              <Show when={paths()[entry.key]}>
                {(value) => (
                  <SettingsRowV2
                    title={language.t(`settings.storage.${entry.i18n}`)}
                    description={language.t(`settings.storage.${entry.i18n}.description`)}
                    minLevel={entry.level}
                  >
                    <PathValue
                      value={value()}
                      onCopy={copy}
                      onOpen={canOpen() ? open : undefined}
                      copyLabel={language.t("settings.storage.copy")}
                      openLabel={language.t("settings.storage.open")}
                    />
                  </SettingsRowV2>
                )}
              </Show>
            )}
          </For>
        </SettingsListV2>

        {/* ── Activity log ─────────────────────────────────────────────────────────────────────────
            Log retention belongs BESIDE storage rather than in a new tab, and this is that row.

            ⚠️ **Which knob this is, and which it deliberately is not.** This is the LOCAL log: it never
            leaves the machine, and the self-healing loop reads it — *"an agent asked to repair an
            instance needs to READ what went wrong."* There is therefore **no off switch here and there
            must never be one**; a lay user who silenced this would be disabling the thing that makes
            their own instance diagnosable, and they would do it believing they had turned off
            another system feature. The description below makes clear that these logs stay local.

            The controls write the active instance through PATCH /config. Core projects that SQLite row
            into a synchronous hot-path policy, so the already-open writer changes immediately. */}
        <div>
          <h3 class="settings-v2-section-title">{language.t("settings.storage.logs.title")}</h3>
          <p class="settings-v2-tab-description">{language.t("settings.storage.logs.description")}</p>
        </div>

        <SettingsListV2>
          <SettingsRowV2
            title={language.t("settings.storage.workLog.title")}
            description={language.t("settings.storage.workLog.description")}
            info={language.t("settings.storage.workLog.description.more")}
            minLevel="advanced"
          >
            <SelectV2
              appearance="inline"
              data-action="settings-work-log-max"
              options={workLogOptions()}
              current={
                workLogOptions().find((option) => option.value === (logConfig().work_log_max_mb ?? WORK_LOG.mb)) ??
                workLogOptions()[3]
              }
              value={(option) => option.id}
              label={(option) => option.label}
              onSelect={(option) => {
                if (!option || option.value === (logConfig().work_log_max_mb ?? WORK_LOG.mb)) return
                void saveLog({ ...logConfig(), work_log_max_mb: option.value })
              }}
            />
          </SettingsRowV2>
          <SettingsRowV2
            title={language.t("settings.storage.logs.retention")}
            description={language.t("settings.storage.logs.retention.description", {
              days: logConfig().retention_days ?? RETENTION.days,
              size: RETENTION.size,
            })}
            info={language.t("settings.storage.logs.retention.description.more", {
              days: logConfig().retention_days ?? RETENTION.days,
              size: RETENTION.size,
            })}
            minLevel="advanced"
          >
            <SelectV2
              appearance="inline"
              data-action="settings-log-retention"
              options={retentionOptions()}
              current={
                retentionOptions().find((option) => option.value === (logConfig().retention_days ?? RETENTION.days)) ??
                retentionOptions()[1]
              }
              value={(option) => option.id}
              label={(option) => option.label}
              onSelect={(option) => {
                if (!option || option.value === (logConfig().retention_days ?? RETENTION.days)) return
                void saveLog({ ...logConfig(), retention_days: option.value })
              }}
            />
          </SettingsRowV2>
          <SettingsRowV2
            title={language.t("settings.storage.logs.level")}
            description={
              <>
                {language.t("settings.storage.logs.level.description")}
                <SettingsExplainV2 label={language.t("settings.storage.logs.level")}>
                  {language.t("settings.storage.logs.level.description.more")}
                </SettingsExplainV2>
              </>
            }
            minLevel="advanced"
          >
            <LogLevelSelect
              options={levelOptions()}
              current={logConfig().level ?? "info"}
              action="settings-log-level"
              onChange={(level) => saveLog({ ...logConfig(), level })}
            />
          </SettingsRowV2>
        </SettingsListV2>

        <Show when={expertise.atLeast("developer")}>
          <div>
            <h3 class="settings-v2-section-title">{language.t("settings.storage.logs.subsystems.title")}</h3>
            <p class="settings-v2-tab-description">{language.t("settings.storage.logs.subsystems.description")}</p>
          </div>
          <SettingsListV2>
            <For each={Object.entries(LogSettings.subsystems)}>
              {([subsystem, label]) => (
                <SettingsRowV2 title={label} description={subsystem}>
                  <LogLevelSelect
                    options={levelOptions()}
                    current={logConfig().subsystems?.[subsystem] ?? logConfig().level ?? "info"}
                    action={`settings-log-subsystem-${subsystem}`}
                    onChange={(level) =>
                      saveLog({
                        ...logConfig(),
                        subsystems: { ...logConfig().subsystems, [subsystem]: level },
                      })
                    }
                  />
                </SettingsRowV2>
              )}
            </For>
          </SettingsListV2>
        </Show>
      </div>
    </>
  )
}

const RETENTION = {
  days: LogBounds.MAX_AGE_DAYS,
  size: `${Math.round(LogBounds.TOTAL_BYTES / (1024 * 1024))} MB`,
}

interface LevelOption {
  id: LogLevel
  value: LogLevel
  label: string
}

const LogLevelSelect: Component<{
  options: LevelOption[]
  current: LogLevel
  action: string
  onChange: (level: LogLevel) => void | Promise<void>
}> = (props) => (
  <SelectV2
    appearance="inline"
    data-action={props.action}
    options={props.options}
    current={props.options.find((option) => option.value === props.current) ?? props.options[1]}
    value={(option) => option.id}
    label={(option) => option.label}
    onSelect={(option) => {
      if (!option || option.value === props.current) return
      void props.onChange(option.value)
    }}
  />
)

const PathValue: Component<{
  value: string
  copyLabel: string
  openLabel: string
  onCopy: (value: string) => void
  onOpen?: (value: string) => void
}> = (props) => (
  <div class="flex min-w-0 items-center gap-1.5">
    {/* `select-all` + title: the path is often longer than the row, so a click selects the whole thing
        and the tooltip shows it in full even when it is visually truncated. */}
    <code
      class="min-w-0 flex-1 select-all truncate rounded bg-v2-background-bg-deep px-1.5 py-1 text-[12px] text-v2-text-text-muted"
      title={props.value}
      data-slot="settings-v2-storage-path"
    >
      {props.value}
    </code>
    <ButtonV2
      variant="ghost"
      size="small"
      onClick={() => props.onCopy(props.value)}
      aria-label={props.copyLabel}
      title={props.copyLabel}
    >
      <Icon name="copy" size="normal" />
    </ButtonV2>
    <Show when={props.onOpen}>
      {(onOpen) => (
        <ButtonV2
          variant="ghost"
          size="small"
          onClick={() => onOpen()(props.value)}
          aria-label={props.openLabel}
          title={props.openLabel}
        >
          <Icon name="folder" size="normal" />
        </ButtonV2>
      )}
    </Show>
  </div>
)
