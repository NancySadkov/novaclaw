import { useNavigate } from "@solidjs/router"
import { ButtonV2 } from "@novaclaw/ui/v2/button-v2"
import { Icon } from "@novaclaw/ui/v2/icon"
import { useDialog } from "@novaclaw/ui/context/dialog"
import { Show, type Component } from "solid-js"
import { DialogExpertise } from "@/components/settings-v2/dialog-expertise"
import { GoldGlyph } from "@/components/gold-glyph"
import { useLanguage } from "@/context/language"

export const ExpertiseGate: Component<{
  title: string
  description: string
  glyph?: string
}> = (props) => {
  const language = useLanguage()
  const dialog = useDialog()
  const navigate = useNavigate()

  return (
    <div class="flex h-full w-full flex-1 flex-col items-center justify-center gap-4 self-stretch px-8 text-center">
      <Show when={props.glyph} fallback={<Icon name="settings-gear" size="large" class="text-text-weak" />}>
        {(name) => <GoldGlyph name={name()} class="size-12 opacity-80" />}
      </Show>
      <h1 class="text-lg text-text-base">{props.title}</h1>
      <p class="max-w-prose text-sm text-text-weak">{props.description}</p>
      <p class="max-w-prose text-sm text-text-weak">{language.t("expertise.gate.hint")}</p>
      <div class="flex items-center gap-2">
        <ButtonV2 size="small" onClick={() => dialog.push(() => <DialogExpertise />)}>
          {language.t("expertise.gate.change")}
        </ButtonV2>
        <ButtonV2 size="small" variant="ghost-muted" onClick={() => navigate("/")}>
          {language.t("expertise.gate.home")}
        </ButtonV2>
      </div>
    </div>
  )
}
