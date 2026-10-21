import { useLanguage } from "@/context/language"
import { useServerSync } from "@/context/server-sync"
import { reportedWrite } from "@/utils/config-write"
import { showToast } from "@/utils/toast"

export function useSettingsConfigWrite() {
  const language = useLanguage()
  const serverSync = useServerSync()

  return (patch: Record<string, unknown>) =>
    reportedWrite(
      () => serverSync().updateConfig(patch as never),
      (description) =>
        showToast({
          variant: "error",
          title: language.t("common.requestFailed"),
          description,
        }),
    )
}
