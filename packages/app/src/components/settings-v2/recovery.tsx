import { Component, createSignal, onCleanup } from "solid-js"
import { ButtonV2 } from "@novaclaw/ui/v2/button-v2"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"
import { Persist, removePersisted } from "@/utils/persist"
import { NovaHealthBoard } from "./nova-health"
import { SettingsListV2 } from "./parts/list"
import { SettingsRowV2 } from "./parts/row"
import { SettingsExplainV2 } from "./explain"

const UI_PREF_TARGETS = [
  { key: "settings.v3" },
  Persist.global("home"),
  Persist.global("emotion-capsule"),
  Persist.global("novaclaw-theme-id"),
  Persist.global("novaclaw-color-scheme"),
]

export const SettingsRecoveryV2: Component = () => {
  const language = useLanguage()
  const platform = usePlatform()

  const [armed, setArmed] = createSignal(false)
  let disarm: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(disarm))

  const resetUi = () => {
    if (!armed()) {
      setArmed(true)
      clearTimeout(disarm)
      disarm = setTimeout(() => setArmed(false), 4000)
      return
    }
    for (const target of UI_PREF_TARGETS) removePersisted(target, platform)
    void platform.storage?.flush?.().finally(() => location.reload())
  }

  return (
    <>
      <div class="settings-v2-tab-header">
        <h2 class="settings-v2-tab-title">{language.t("settings.tab.recovery")}</h2>
      </div>

      <div class="settings-v2-tab-body">
        <NovaHealthBoard />

        <div class="settings-v2-section">
          <h3 class="settings-v2-section-title">{language.t("settings.recovery.section.restore")}</h3>
          <SettingsListV2>
            <SettingsRowV2
              title={language.t("settings.recovery.row.resetUi.title")}
              description={
                <>
                  {language.t("settings.recovery.row.resetUi.description")}
                  <SettingsExplainV2 label={language.t("settings.recovery.row.resetUi.title")}>
                    {language.t("settings.recovery.row.resetUi.description.more")}
                  </SettingsExplainV2>
                </>
              }
            >
              <ButtonV2
                size="normal"
                variant={armed() ? "danger" : "neutral"}
                onClick={resetUi}
                data-action="settings-recovery-reset-ui"
              >
                {armed()
                  ? language.t("settings.recovery.row.resetUi.confirm")
                  : language.t("settings.recovery.row.resetUi.action")}
              </ButtonV2>
            </SettingsRowV2>

            <SettingsRowV2
              title={language.t("settings.recovery.row.snapshots.title")}
              description={
                <>
                  {language.t("settings.recovery.row.snapshots.description")}
                  <SettingsExplainV2 label={language.t("settings.recovery.row.snapshots.title")}>
                    {language.t("settings.recovery.row.snapshots.description.more")}
                  </SettingsExplainV2>
                </>
              }
            >
              <ButtonV2 size="normal" variant="neutral" disabled data-action="settings-recovery-snapshots">
                {language.t("settings.recovery.row.snapshots.action")}
              </ButtonV2>
            </SettingsRowV2>

            <SettingsRowV2
              title={language.t("settings.recovery.row.factory.title")}
              description={language.t("settings.recovery.row.factory.description")}
            >
              <ButtonV2 size="normal" variant="neutral" disabled data-action="settings-recovery-factory-reset">
                {language.t("settings.recovery.row.factory.action")}
              </ButtonV2>
            </SettingsRowV2>
          </SettingsListV2>
        </div>
      </div>
    </>
  )
}
