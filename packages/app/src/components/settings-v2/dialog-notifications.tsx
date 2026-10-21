import { type Component } from "solid-js"
import { Dialog } from "@novaclaw/ui/v2/dialog-v2"
import { useLanguage } from "@/context/language"
import { useNotification } from "@/context/notification"
import { NotificationRowsV2 } from "./notifications-list"

export const DialogNotifications: Component = () => {
  const language = useLanguage()
  const notifications = useNotification()
  return (
    <Dialog size="content">
      <div class="flex max-h-[80vh] w-[34rem] max-w-[90vw] flex-col gap-3 overflow-y-auto px-6 py-6">
        <div class="flex flex-col gap-1">
          <span class="text-[15px] font-semibold text-v2-text-text-base">
            {language.t("settings.health.notifications.all")}
          </span>
          <span class="text-[12px] text-v2-text-text-muted">
            {language.t("settings.health.notifications.allDescription")}
          </span>
        </div>
        <NotificationRowsV2 entries={notifications.history.all()} />
      </div>
    </Dialog>
  )
}
