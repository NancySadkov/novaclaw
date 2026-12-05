import { Switch } from "@novaclaw/ui/v2/switch-v2"
import { TextInputV2 } from "@novaclaw/ui/v2/text-input-v2"
import { SECOND_MS, fromMs } from "./units"
import { type Component, Show } from "solid-js"
import { showToast } from "@/utils/toast"
import { useLanguage, type TranslationKey } from "@/context/language"
import { useServerSync } from "@/context/server-sync"
import { SettingsListV2 } from "./parts/list"
import { SettingsRowV2 } from "./parts/row"
import { SettingsExplainV2 } from "./explain"
import { SettingsNumberFieldV2 } from "./parts/number-field"


interface ThrottleConfig {
  hostIntervalMs?: number
  burst?: number
  perHostConcurrency?: number
  dailyPerHost?: number
  sameUrlLimit?: number
}

interface WebSearchConfig {
  searxngUrl?: string
  disabledEngines?: string[]
  timeoutMs?: number
  throttle?: ThrottleConfig
}

const THROTTLE_FIELDS: Array<{
  key: keyof ThrottleConfig
  label: TranslationKey
  hint: TranslationKey
  fallback: number
  min: number
  unitMs?: number
  max: number
}> = [
  {
    key: "hostIntervalMs",
    label: "settings.webSearch.throttle.interval",
    hint: "settings.webSearch.throttle.interval.hint",
    fallback: 4000,
    min: 0,
    unitMs: SECOND_MS,
    max: 86_400,
  },
  {
    key: "burst",
    label: "settings.webSearch.throttle.burst",
    hint: "settings.webSearch.throttle.burst.hint",
    fallback: 3,
    min: 1,
    max: 10_000,
  },
  {
    key: "perHostConcurrency",
    label: "settings.webSearch.throttle.concurrency",
    hint: "settings.webSearch.throttle.concurrency.hint",
    fallback: 1,
    min: 1,
    max: 1_000,
  },
  {
    key: "dailyPerHost",
    label: "settings.webSearch.throttle.daily",
    hint: "settings.webSearch.throttle.daily.hint",
    fallback: 150,
    min: 1,
    max: 1_000_000,
  },
  {
    key: "sameUrlLimit",
    label: "settings.webSearch.throttle.sameUrl",
    hint: "settings.webSearch.throttle.sameUrl.hint",
    fallback: 3,
    min: 1,
    max: 1_000,
  },
]

const BUILTIN_ENGINES: Array<{ id: string; label: string }> = [
  { id: "duckduckgo", label: "DuckDuckGo" },
  { id: "wikipedia", label: "Wikipedia" },
]

export const SettingsWebSearchV2: Component = () => {
  const language = useLanguage()
  const serverSync = useServerSync()

  const current = (): WebSearchConfig => (serverSync().data.config as { web_search?: WebSearchConfig }).web_search ?? {}
  const usingSearxng = () => (current().searxngUrl ?? "").trim().length > 0
  const airgapped = () => (serverSync().data.config as { offline?: boolean }).offline === true

  const statusLine = () =>
    airgapped()
      ? language.t("settings.webSearch.status.airgapped")
      : usingSearxng()
        ? language.t("settings.webSearch.status.searxng")
        : language.t("settings.webSearch.status.builtin")

  async function persist(patch: Partial<WebSearchConfig>) {
    const next = { ...current(), ...patch }
    await serverSync()
      .updateConfig({ web_search: next } as never)
      .catch((error: unknown) => {
        showToast({
          variant: "error",
          title: language.t("settings.webSearch.toast.failed"),
          description: error instanceof Error ? error.message : String(error),
        })
      })
  }

  const throttle = (): ThrottleConfig => current().throttle ?? {}

  const persistThrottle = (key: keyof ThrottleConfig, raw: string) => {
    const trimmed = raw.trim()
    const value = trimmed === "" ? 0 : Number(trimmed)
    if (!Number.isFinite(value) || value < 0) return
    return persist({ throttle: { ...throttle(), [key]: value } })
  }

  const fieldValue = (key: keyof ThrottleConfig) => {
    const value = throttle()[key]
    return value === undefined || value <= 0 ? "" : String(value)
  }

  const toggleEngine = (id: string, enabled: boolean) => {
    const disabled = new Set(current().disabledEngines ?? [])
    if (enabled) disabled.delete(id)
    else disabled.add(id)
    return persist({ disabledEngines: [...disabled] })
  }

  return (
    <>
      <div class="settings-v2-tab-header">
        <h2 class="settings-v2-tab-title">{language.t("settings.webSearch.title")}</h2>
        <p class="settings-v2-tab-description">{language.t("settings.webSearch.description")}</p>
      </div>

      <div class="settings-v2-tab-body">
        <p class="settings-v2-field-description" classList={{ "settings-v2-server-dialog-error": airgapped() }}>
          {language.t("settings.webSearch.status")}: {statusLine()}
        </p>

        <SettingsListV2>
          <SettingsRowV2
            title={language.t("settings.webSearch.row.searxng.title")}
            description={language.t("settings.webSearch.row.searxng.description")}
          >
            <TextInputV2
              type="text"
              appearance="large"
              class="!w-full self-stretch"
              value={current().searxngUrl ?? ""}
              placeholder="http://localhost:8080"
              spellcheck={false}
              autocomplete="off"
              onChange={(event) => void persist({ searxngUrl: event.currentTarget.value.trim() })}
            />
          </SettingsRowV2>
        </SettingsListV2>

        <div class="settings-v2-section">
          <h3 class="settings-v2-section-title">{language.t("settings.webSearch.builtin.title")}</h3>
          <p class="settings-v2-field-description">
            {usingSearxng()
              ? language.t("settings.webSearch.builtin.overridden")
              : language.t("settings.webSearch.builtin.description")}
          </p>
          <SettingsListV2>
            <Show when={!usingSearxng()} fallback={null}>
              {BUILTIN_ENGINES.map((engine) => (
                <SettingsRowV2 title={engine.label} description={language.t("settings.webSearch.builtin.engineHint")}>
                  <Switch
                    checked={!(current().disabledEngines ?? []).includes(engine.id)}
                    onChange={(checked) => void toggleEngine(engine.id, checked)}
                    aria-label={engine.label}
                  />
                </SettingsRowV2>
              ))}
            </Show>
          </SettingsListV2>
        </div>

        {/* The traffic governor. Whole tab is Advanced+ (TAB_LEVELS "web-search": "advanced"), so these
            are already hidden from a normal user — but they are the one surface here that can cause real
            harm, so the warning is explicit rather than implied. */}
        <div class="settings-v2-section">
          <h3 class="settings-v2-section-title">
            {language.t("settings.webSearch.throttle.title")}
            <SettingsExplainV2 label={language.t("settings.webSearch.throttle.title")}>
              {language.t("settings.webSearch.throttle.description.more")}
            </SettingsExplainV2>
          </h3>
          <p class="settings-v2-field-description">{language.t("settings.webSearch.throttle.description")}</p>
          <p class="settings-v2-field-description settings-v2-server-dialog-error">
            {language.t("settings.webSearch.throttle.warning")}
          </p>
          <SettingsListV2>
            {THROTTLE_FIELDS.map((field) => (
              <SettingsRowV2 title={language.t(field.label)} description={language.t(field.hint)}>
                <SettingsNumberFieldV2
                  class="!w-32 self-stretch"
                  value={() => {
                    const raw = Number(fieldValue(field.key)) || undefined
                    if (raw === undefined) return undefined
                    return field.unitMs ? raw / field.unitMs : raw
                  }}
                  min={field.min}
                  max={field.max}
                  placeholder={field.unitMs ? fromMs(field.fallback, field.unitMs) : String(field.fallback)}
                  ariaLabel={language.t(field.label)}
                  onCommit={(shown) =>
                    void persistThrottle(field.key, String(field.unitMs ? shown * field.unitMs : shown))
                  }
                  onClear={() => void persistThrottle(field.key, "")}
                />
              </SettingsRowV2>
            ))}
          </SettingsListV2>
        </div>
      </div>
    </>
  )
}
