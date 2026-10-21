import { Dialog } from "@novaclaw/ui/v2/dialog-v2"
import { Icon } from "@novaclaw/ui/v2/icon"
import { useLanguage } from "@/context/language"

export function AgentHelpDialog(props: { onDismiss: () => void }) {
  const language = useLanguage()
  const sections = ["colleague", "project", "model", "chat"] as const
  return (
    <Dialog size="full">
      <div class="flex h-full w-full flex-col overflow-hidden bg-v2-background-bg-base text-v2-text-text-base">
        <div class="flex items-center gap-3 border-b border-v2-border-border-base px-4 py-3">
          <button
            type="button"
            class="shrink-0 rounded-md p-1.5 text-v2-text-text-faint hover:bg-v2-background-bg-layer-03 hover:text-v2-text-text-base"
            aria-label={language.t("agentHelp.back")}
            title={language.t("agentHelp.back")}
            onClick={props.onDismiss}
          >
            <Icon name="chevron-left" size="normal" />
          </button>
          <span class="min-w-0 flex-1 truncate text-sm font-semibold">{language.t("agentHelp.title")}</span>
          <button type="button" class="text-xs text-v2-text-text-muted hover:underline" onClick={props.onDismiss}>
            {language.t("agentHelp.close")}
          </button>
        </div>

        <div class="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          <div class="mx-auto flex max-w-[60ch] flex-col gap-5">
            {sections.map((key) => (
              <section>
                <h3 class="text-xs font-semibold uppercase tracking-wide text-v2-text-text-muted">
                  {language.t(`agentHelp.${key}.title`)}
                </h3>
                <p class="mt-1.5 text-[13px] leading-5 text-v2-text-text-base">
                  {language.t(`agentHelp.${key}.body`)}
                </p>
              </section>
            ))}
          </div>
        </div>
      </div>
    </Dialog>
  )
}
