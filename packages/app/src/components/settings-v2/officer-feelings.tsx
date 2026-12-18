import { Switch } from "@novaclaw/ui/v2/switch-v2"
import { SelectV2 } from "@novaclaw/ui/v2/select-v2"
import { Touch } from "@novaclaw/core/visceral/touch"
import { FeltTime } from "@novaclaw/core/session/runner/felt-time"
import { Perplexity } from "@novaclaw/core/perplexity/perplexity"
import { type Component, Show } from "solid-js"
import { useLanguage } from "@/context/language"
import { SettingsListV2 } from "./parts/list"
import { SettingsRowV2 } from "./parts/row"
import { usePersist } from "./officer-delivery"

export const feelsEmotions = (config: Record<string, unknown> | undefined): boolean =>
  config?.["emotions"] === true && config["visceralMode"] === true

export const OfficerFeelings: Component<{
  agentID: string
  config: () => Record<string, unknown> | undefined
  onChanged?: () => void
}> = (props) => {
  const language = useLanguage()
  const persist = usePersist(() => props.agentID, props.onChanged)
  const felt = () => FeltTime.settingsOf(props.config() as FeltTime.Officer | undefined)
  const perplexity = () => Perplexity.settingsOf(props.config() as Perplexity.Officer | undefined)
  const thresholdOf = (raw: string): number | undefined => {
    const parsed = Number(raw)
    return Number.isFinite(parsed) && parsed >= Perplexity.MIN_THRESHOLD && parsed <= Perplexity.MAX_THRESHOLD ? parsed : undefined
  }
  const minutesOf = (raw: string): number | undefined => {
    const parsed = Math.round(Number(raw))
    return Number.isFinite(parsed) && parsed >= 1 ? parsed : undefined
  }
  return (
    <div class="settings-v2-section">
      <h3 class="settings-v2-section-title">{language.t("officer.feelings.title")}</h3>
      <SettingsListV2>
        <SettingsRowV2
          title={language.t("officer.emotions.row.title")}
          description={language.t("officer.emotions.row.description")}
          info={language.t("officer.emotions.row.more")}
        >
          <Switch
            data-action="officer-emotions"
            checked={feelsEmotions(props.config())}
            onChange={(checked) => void persist(checked ? { emotions: true, visceralMode: true } : { emotions: false })}
          />
        </SettingsRowV2>
        <Show when={props.config()?.["visceralMode"] === true}>
          <SettingsRowV2
            title={language.t("officer.viscerals.arrival.title")}
            description={language.t("officer.viscerals.arrival.description")}
            info={language.t("officer.viscerals.arrival.more")}
          >
            <SelectV2
              appearance="inline"
              data-action="officer-touch-arrival"
              options={[...Touch.ARRIVALS]}
              current={Touch.arrivalOf(props.config()?.["touchArrival"])}
              placement="bottom-end"
              gutter={6}
              value={(option) => option}
              label={(option) => language.t(`officer.viscerals.arrival.${option}`)}
              onSelect={(option) => option && void persist({ touchArrival: option })}
            />
          </SettingsRowV2>
        </Show>
        <SettingsRowV2
          title={language.t("officer.feelings.clock.title")}
          description={language.t("officer.feelings.clock.description")}
          info={language.t("officer.feelings.clock.more")}
        >
          <Switch
            data-action="officer-tool-clock"
            checked={felt().afterTools}
            onChange={(checked) => void persist({ toolClock: checked })}
          />
        </SettingsRowV2>
        <SettingsRowV2
          title={language.t("officer.feelings.wake.title")}
          description={language.t("officer.feelings.wake.description")}
          info={language.t("officer.feelings.wake.more")}
        >
          <Switch
            data-action="officer-wake-feeling"
            checked={felt().wake}
            onChange={(checked) => void persist({ wakeFeeling: checked })}
          />
        </SettingsRowV2>
        <Show when={felt().wake}>
          <SettingsRowV2
            title={language.t("officer.feelings.wakeMinutes.title")}
            description={language.t("officer.feelings.wakeMinutes.description")}
          >
            <span class="flex items-center gap-2 text-xs text-v2-text-text-muted">
              <input
                aria-label={language.t("officer.feelings.wakeMinutes.title")}
                data-action="officer-wake-minutes"
                class="w-20 rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-1.5 text-sm text-v2-text-text-base"
                type="number"
                min="1"
                step="1"
                value={felt().wakeMinutes}
                onChange={(event) => {
                  const minutes = minutesOf(event.currentTarget.value)
                  if (minutes === undefined) event.currentTarget.value = String(felt().wakeMinutes)
                  else void persist({ wakeMinutes: minutes })
                }}
              />
              <span>{language.t("officer.feelings.wakeMinutes.unit")}</span>
            </span>
          </SettingsRowV2>
          <SettingsRowV2
            title={language.t("officer.feelings.wakeClock.title")}
            description={language.t("officer.feelings.wakeClock.description")}
          >
            <Switch
              data-action="officer-wake-clock"
              checked={felt().wakeClock}
              onChange={(checked) => void persist({ wakeClock: checked })}
            />
          </SettingsRowV2>
        </Show>
        <SettingsRowV2
          title={language.t("officer.feelings.newDay.title")}
          description={language.t("officer.feelings.newDay.description")}
        >
          <Switch
            data-action="officer-new-day"
            checked={felt().newDay}
            onChange={(checked) => void persist({ newDayFeeling: checked })}
          />
        </SettingsRowV2>
        <SettingsRowV2
          title={language.t("officer.feelings.perplexity.title")}
          description={language.t("officer.feelings.perplexity.description")}
          info={language.t("officer.feelings.perplexity.more")}
        >
          <Switch
            data-action="officer-perplexity"
            checked={perplexity().measured}
            onChange={(checked) => void persist({ perplexity: checked })}
          />
        </SettingsRowV2>
        <Show when={perplexity().measured}>
          <SettingsRowV2
            title={language.t("officer.feelings.perplexityThreshold.title")}
            description={language.t("officer.feelings.perplexityThreshold.description")}
            info={language.t("officer.feelings.perplexityThreshold.more")}
          >
            <input
              aria-label={language.t("officer.feelings.perplexityThreshold.title")}
              data-action="officer-perplexity-threshold"
              class="w-20 rounded-md border border-v2-border-border-base bg-v2-background-bg-layer-01 px-2 py-1.5 text-sm text-v2-text-text-base"
              type="number"
              min={Perplexity.MIN_THRESHOLD}
              max={Perplexity.MAX_THRESHOLD}
              step="0.5"
              value={perplexity().threshold}
              onChange={(event) => {
                const threshold = thresholdOf(event.currentTarget.value)
                if (threshold === undefined) event.currentTarget.value = String(perplexity().threshold)
                else void persist({ perplexityThreshold: threshold })
              }}
            />
          </SettingsRowV2>
        </Show>
        <SettingsRowV2
          title={language.t("officer.feelings.selfAssess.title")}
          description={language.t("officer.feelings.selfAssess.description")}
          info={language.t("officer.feelings.selfAssess.more")}
        >
          <Switch
            data-action="officer-perplexity-self-assess"
            checked={perplexity().selfAssess}
            onChange={(checked) => void persist({ perplexitySelfAssess: checked })}
          />
        </SettingsRowV2>
      </SettingsListV2>
    </div>
  )
}
