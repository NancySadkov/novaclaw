import type { Component } from "solid-js"
import { useLanguage } from "@/context/language"
import { useServerSync } from "@/context/server-sync"
import { showToast } from "@/utils/toast"
import { BUILTIN, CompactionFieldsV2, type CompactionValues } from "./compaction-fields"

export const globalCompactionOf = (config: unknown): CompactionValues | undefined =>
  (config as { compaction?: CompactionValues } | undefined)?.compaction

export const inheritedCompaction = (config: unknown): Required<CompactionValues> => {
  const global = globalCompactionOf(config)
  return {
    everyToolCalls: global?.everyToolCalls ?? BUILTIN.everyToolCalls,
    prompt: global?.prompt?.trim() || BUILTIN.prompt,
  }
}

export const SettingsCompactionV2: Component = () => {
  const language = useLanguage()
  const serverSync = useServerSync()
  const own = () => globalCompactionOf(serverSync().data.config)
  const failed = (error: unknown) =>
    showToast({
      variant: "error",
      title: language.t("settings.compaction.failed"),
      description: error instanceof Error ? error.message : String(error),
    })
  const save = (next: CompactionValues) => serverSync().updateConfig({ compaction: next } as never).catch(failed)
  const clear = (key: keyof CompactionValues) => serverSync().removeConfig([["compaction", key]]).catch(failed)

  return (
    <>
      <div class="settings-v2-tab-header">
        <h2 class="settings-v2-tab-title">{language.t("settings.compaction.title")}</h2>
        <p class="settings-v2-tab-description">{language.t("settings.compaction.description")}</p>
      </div>
      <div class="settings-v2-tab-body">
        <div class="settings-v2-section">
          <CompactionFieldsV2 own={own} inherited={() => BUILTIN} inheritedFrom="builtin" save={save} clear={clear} />
        </div>
      </div>
    </>
  )
}
