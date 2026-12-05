import { SelectV2 } from "@novaclaw/ui/v2/select-v2"
import { TextInputV2 } from "@novaclaw/ui/v2/text-input-v2"
import { createMemo } from "solid-js"
import { useLanguage } from "@/context/language"
import { PRESETS, optId, optLabel, numFromText, shownNumber, TOKEN_FIELDS, type FieldKey, type Opt } from "./preset-value"

export interface PresetFieldProps {
  readonly field: FieldKey
  readonly value: () => string
  readonly onValue: (next: string) => void
  readonly ariaLabel: string
  readonly commit?: "input" | "change"
}

export const PresetFieldV2 = (p: PresetFieldProps) => {
  const language = useLanguage()
  const options = createMemo<Opt[]>(() =>
    PRESETS[p.field].map((preset) => ({ id: optId(preset), num: preset.num, label: optLabel(preset, language.t) })),
  )
  const currentNum = () => numFromText(p.value())
  const matched = () => options().find((o) => o.num === currentNum())
  const customOpt = (): Opt | undefined =>
    currentNum() !== undefined && !matched()
      ? {
          id: "custom",
          num: currentNum(),
          label: `${language.t("settings.models.config.preset.custom")} (${shownNumber(p.field, currentNum()!)})`,
        }
      : undefined
  const allOptions = () => {
    const extra = customOpt()
    return extra ? [...options(), extra] : options()
  }
  const current = () => matched() ?? customOpt() ?? options()[0]
  return (
    <div class="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
      <SelectV2<Opt>
        appearance="inline"
        aria-label={p.ariaLabel}
        options={allOptions()}
        current={current()}
        value={(o) => o.id}
        label={(o) => o.label}
        placement="bottom-end"
        gutter={6}
        onSelect={(o) => o && p.onValue(o.num === undefined ? "" : String(o.num))}
      />
      <div class="w-[76px] min-w-0 shrink-0">
        <TextInputV2
          class="w-full"
          type="text"
          appearance="base"
          inputmode={TOKEN_FIELDS.has(p.field) ? "text" : "decimal"}
          value={p.value()}
          onInput={(event) => (p.commit ?? "input") === "input" && p.onValue(event.currentTarget.value)}
          onChange={(event) => (p.commit ?? "input") === "change" && p.onValue(event.currentTarget.value)}
          onFocus={(event) => event.currentTarget.select()}
          placeholder={TOKEN_FIELDS.has(p.field) ? "256K" : language.t("settings.models.config.defaultPlaceholder")}
          spellcheck={false}
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
          aria-label={p.ariaLabel}
        />
      </div>
    </div>
  )
}
