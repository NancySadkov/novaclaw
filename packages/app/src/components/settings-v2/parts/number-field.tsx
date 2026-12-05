import { Show, createSignal } from "solid-js"
import { TextInputV2 } from "@novaclaw/ui/v2/text-input-v2"
import { useLanguage } from "@/context/language"
import { formatTokenCount, parseTokenCount } from "@/utils/token-count"

export interface SettingsNumberFieldProps {
  readonly value: () => number | undefined
  readonly onCommit: (next: number) => void
  readonly onClear?: () => void
  readonly min: number
  readonly max: number
  readonly step?: number
  readonly allowDecimal?: boolean
  readonly placeholder?: string
  readonly ariaLabel: string
  readonly unit?: string
  readonly class?: string
  readonly tokens?: boolean
}

export function parseSettingsNumber(
  raw: string,
  range: { min: number; max: number; allowDecimal?: boolean; tokens?: boolean },
): number | undefined {
  const parsed = range.tokens ? (parseTokenCount(raw) ?? Number.NaN) : Number(raw.trim())
  if (!Number.isFinite(parsed)) return undefined
  if (!range.allowDecimal && !Number.isInteger(parsed)) return undefined
  if (parsed < range.min || parsed > range.max) return undefined
  return parsed
}

export function SettingsNumberFieldV2(props: SettingsNumberFieldProps) {
  const language = useLanguage()
  const [refused, setRefused] = createSignal(false)

  const text = () => {
    const value = props.value()
    return value === undefined ? "" : props.tokens ? formatTokenCount(value) : String(value)
  }

  const commit = (input: HTMLInputElement) => {
    const typed = input.value.trim()
    if (typed === "") {
      setRefused(false)
      if (props.onClear) props.onClear()
      // No "unset" state on this row, so the box goes back to what is actually in force. Leaving it
      // blank would state a value the config does not hold.
      else input.value = text()
      return
    }
    const parsed = parseSettingsNumber(typed, props)
    if (parsed === undefined) {
      setRefused(true)
      return
    }
    setRefused(false)
    if (parsed !== props.value()) props.onCommit(parsed)
  }

  return (
    <div class="flex flex-col gap-1">
      <div class={props.class}>
        <TextInputV2
          type={props.tokens ? "text" : "number"}
          appearance="base"
          min={String(props.min)}
          max={String(props.max)}
          step={String(props.step ?? 1)}
          value={text()}
          placeholder={props.placeholder}
          invalid={refused()}
          aria-label={props.ariaLabel}
          onFocus={(event) => {
            setRefused(false)
            event.currentTarget.select?.()
          }}
          onChange={(event) => commit(event.currentTarget)}
        />
        <Show when={props.unit}>{(unit) => <span aria-hidden="true">{unit()}</span>}</Show>
      </div>
      <Show when={refused()}>
        <span
          role="alert"
          data-slot="settings-v2-number-refused"
          class="text-[11px] leading-tight text-v2-state-fg-danger"
        >
          {language.t(props.allowDecimal ? "settings.field.number.rangeDecimal" : "settings.field.number.range", {
            min: props.min,
            max: props.max,
          })}
        </span>
      </Show>
    </div>
  )
}
