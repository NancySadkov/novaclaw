import { useNavigate } from "@solidjs/router"
import { Show, createSignal } from "solid-js"
import { AppPage } from "@/components/app-page"
import { SettingsModelsV2 } from "@/components/settings-v2/models"
import { SchedulerPanel } from "./scheduler-panel"
import { useExpertise } from "@/context/expertise"
import { useLanguage } from "@/context/language"

type ModelsTab = "scheduler" | "models"

export function ModelsPage() {
  const navigate = useNavigate()
  const language = useLanguage()
  const expertise = useExpertise()
  const [tab, setTab] = createSignal<ModelsTab>("models")

  const onConfigure = (key: { readonly providerID: string; readonly modelID: string }) => {
    const params = new URLSearchParams({
      providerID: key.providerID,
      modelID: key.modelID,
      returnTo: "/models",
    })
    navigate(`/models/configure?${params.toString()}`)
  }

  const modelsView = (
    <div class="min-h-0 flex-1 overflow-y-auto">
      <SettingsModelsV2 onConfigure={onConfigure} />
    </div>
  )

  return (
    <AppPage class="models-app flex flex-col overflow-hidden">
      <Show when={expertise.atLeast("developer")} fallback={modelsView}>
        <div class="models-tabs" role="tablist" aria-label={language.t("settings.models.tabs.label")}>
          <button
            type="button"
            role="tab"
            data-models-tab="scheduler"
            aria-selected={tab() === "scheduler"}
            onClick={() => setTab("scheduler")}
          >
            {language.t("debug.page.scheduler")}
          </button>
          <button
            type="button"
            role="tab"
            data-models-tab="models"
            aria-selected={tab() === "models"}
            onClick={() => setTab("models")}
          >
            {language.t("settings.models.title")}
          </button>
        </div>
        <Show when={tab() === "scheduler"} fallback={modelsView}>
          <div class="min-h-0 flex-1 overflow-y-auto">
            <div class="models-scheduler">
              <SchedulerPanel />
            </div>
          </div>
        </Show>
      </Show>
    </AppPage>
  )
}
