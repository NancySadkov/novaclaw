import { ButtonV2 } from "@novaclaw/ui/v2/button-v2"
import type { Component } from "solid-js"
import { showToast } from "@/utils/toast"
import { useLanguage } from "@/context/language"
import { useServerSync } from "@/context/server-sync"
import { useConfirm } from "@/components/dialog-confirm"
import { RequiresLevel } from "@/context/expertise"
import { isJSONObject, JSONCParseError, parseJSONC } from "@/utils/jsonc"


const SECRET_KEY = /key|token|secret|authorization|password|credential/i

export function sanitizeModelBundle(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeModelBundle)
  if (value === null || typeof value !== "object") return value
  const out: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEY.test(key)) continue
    if (key === "headers") continue
    out[key] = sanitizeModelBundle(entry)
  }
  return out
}

export const ModelBundleIO: Component = () => {
  const language = useLanguage()
  const serverSync = useServerSync()
  const confirm = useConfirm()

  const exportModels = async () => {
    const config = serverSync().data.config as { models?: Record<string, unknown> }
    const models = sanitizeModelBundle(config.models ?? {})
    const bundle = JSON.stringify({ models }, null, 2) + "\n"
    const api = (
      window as unknown as {
        api?: {
          saveFilePicker?: (opts: { title: string; defaultPath: string }) => Promise<{
            token: string
            path: string
          } | null>
          writePickedFile?: (token: string, content: string) => Promise<void>
        }
      }
    ).api
    if (!api?.saveFilePicker || !api?.writePickedFile) return
    const selection = await api.saveFilePicker({
      title: language.t("settings.providers.export.dialogTitle"),
      defaultPath: "novaclaw-models.json",
    })
    if (!selection) return
    await api.writePickedFile(selection.token, bundle)
    showToast({
      variant: "success",
      icon: "circle-check",
      title: language.t("settings.providers.export.toast"),
      description: selection.path,
    })
  }

  const importModels = async () => {
    const api = (window as unknown as { api?: Record<string, (...args: never[]) => Promise<unknown>> }).api
    if (!api?.openFilePicker || !api?.readPickedFile) return
    const result = (await api.openFilePicker({
      title: language.t("settings.providers.import.dialogTitle"),
      extensions: ["json", "jsonc"],
    } as never)) as { token: string; files: { path: string }[] } | undefined
    if (!result?.files?.length) return
    const buf = (await api.readPickedFile(result.token as never, result.files[0].path as never)) as ArrayBuffer
    let parsed: unknown
    try {
      parsed = parseJSONC(new TextDecoder().decode(buf))
    } catch (error) {
      if (!(error instanceof JSONCParseError)) throw error
      showToast({
        variant: "error",
        title: language.t("settings.providers.import.invalid.title"),
        description: `${language.t("settings.providers.import.invalid.description")} ${error.message}`,
      })
      return
    }
    const models = isJSONObject(parsed) ? parsed.models : undefined
    if (!models || typeof models !== "object" || Array.isArray(models)) {
      showToast({
        variant: "error",
        title: language.t("settings.providers.import.invalid.title"),
        description: language.t("settings.providers.import.invalid.description"),
      })
      return
    }
    const proceed = await confirm({
      title: language.t("settings.providers.import.confirm.title"),
      description: language.t("settings.providers.import.confirm.description"),
      confirmLabel: language.t("settings.providers.import.confirm.action"),
    })
    if (!proceed) return
    const expected = Object.keys(models)
    try {
      await serverSync().updateConfig({ models: sanitizeModelBundle(models) } as never)
      const refreshed = await serverSync().refetchProviders()
      const visible = new Set((refreshed?.models ?? new Map<string, { id: string }[]>()).values().flatMap(
        (list) => list.map((model) => model.id),
      ))
      const missing = expected.filter((modelID) => !visible.has(modelID))
      if (missing.length > 0) {
        throw new Error(language.t("settings.models.new.refreshMissing", { count: missing.length }))
      }
      showToast({ variant: "success", icon: "circle-check", title: language.t("settings.providers.import.toast") })
    } catch (err) {
      showToast({
        variant: "error",
        title: language.t("settings.providers.import.failed"),
        description: err instanceof Error ? err.message : String(err),
      })
    }
  }

  return (
    <RequiresLevel min="advanced">
      <div class="flex gap-2">
        <ButtonV2 size="small" variant="neutral" onClick={() => void exportModels()}>
          {language.t("settings.models.io.export")}
        </ButtonV2>
        <ButtonV2 size="small" variant="neutral" onClick={() => void importModels()}>
          {language.t("settings.models.io.import")}
        </ButtonV2>
      </div>
    </RequiresLevel>
  )
}
