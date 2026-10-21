import { Show, createMemo } from "solid-js"
import { useNavigate, useSearchParams } from "@solidjs/router"
import type { ConfigV2ModelEntry as ModelConfig } from "@novaclaw/sdk/v2/client"
import { ModelConfigScreen } from "@/components/settings-v2/dialog-model-config"
import { useProviders } from "@/hooks/use-providers"
import { useServerSync } from "@/context/server-sync"
import { useServer } from "@/context/server"
import { useGlobal } from "@/context/global"
import { useLanguage } from "@/context/language"
import { providerProbe, type ProbeResult } from "@/utils/fs-api"
import { scopedDirectory } from "@/utils/routing-directory"

type ModelConfigQuery = { providerID?: string; modelID?: string; returnTo?: string }

export function ModelSettingsPage() {
  const [query] = useSearchParams<ModelConfigQuery>()
  const navigate = useNavigate()
  const providers = useProviders()
  const sync = useServerSync()
  const server = useServer()
  const global = useGlobal()
  const language = useLanguage()

  const providerID = () => query.providerID ?? ""
  const modelID = () => query.modelID ?? ""
  const modelConfig = (): ModelConfig | undefined => sync().data.config?.models?.[modelID()]
  const catalog = createMemo(() => providers.model(providerID(), modelID()))
  const catalogProvider = () => [...providers.all().values()].find((provider) => provider.id === providerID())

  const dismiss = () => {
    const target = query.returnTo
    navigate(target?.startsWith("/") && !target.startsWith("//") ? target : "/models")
  }

  const connection = createMemo(() => server.current ?? global.servers.list()[0])
  const probe = async (input: { baseURL: string; apiKey?: string }): Promise<ProbeResult | undefined> => {
    const conn = connection()
    const directory = scopedDirectory(sync().data.path)
    if (!conn || !directory) return undefined
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 8_000)
    try {
      return await providerProbe(conn.http, {
        directory,
        providerID: providerID(),
        baseURL: input.baseURL,
        ...(input.apiKey === undefined ? {} : { apiKey: input.apiKey }),
        signal: controller.signal,
      })
    } catch {
      return undefined
    } finally {
      clearTimeout(timer)
    }
  }

  const defaults = () => {
    const model = catalog()
    if (!model) return undefined
    return {
      capabilities: {
        tools: model.capabilities.tools,
        input: [...model.capabilities.input],
        output: [...model.capabilities.output],
      },
    }
  }

  return (
    <Show
      when={providerID() !== "" && modelID() !== ""}
      fallback={
        <div class="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-v2-text-text-muted">
          <span>{language.t("settings.models.config.missing")}</span>
          <button type="button" class="text-xs text-v2-text-text-accent hover:underline" onClick={dismiss}>
            {language.t("agentConfig.back")}
          </button>
        </div>
      }
    >
      <ModelConfigScreen
        providerID={providerID()}
        modelID={modelID()}
        modelName={modelConfig()?.name ?? catalog()?.name ?? modelID()}
        apiModelID={modelConfig()?.api?.id ?? catalog()?.api?.id ?? modelID()}
        providerApi={catalogProvider()?.api}
        defaults={defaults()}
        probe={probe}
        onDismiss={dismiss}
      />
    </Show>
  )
}
