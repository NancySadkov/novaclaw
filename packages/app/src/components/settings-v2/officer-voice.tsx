import { SelectV2 } from "@novaclaw/ui/v2/select-v2"
import { Switch } from "@novaclaw/ui/v2/switch-v2"
import { type Component, Show } from "solid-js"
import { useGlobal } from "@/context/global"
import { useLanguage } from "@/context/language"
import { useServer } from "@/context/server"
import { useServerSync } from "@/context/server-sync"
import { useNovaGarbStatus } from "@/utils/novagarb-status"
import { showToast } from "@/utils/toast"
import { VOICE_DEFAULT_STYLE, type VoiceChoice, type VoiceGroup, styleChoices, voiceChoices } from "@/utils/voice-choices"
import { SettingsListV2 } from "./parts/list"
import { SettingsRowV2 } from "./parts/row"

interface VoiceOption {
  readonly key: string
  readonly voiceName: string
  readonly label: string
  readonly group: string
}

interface StyleOption {
  readonly key: string
  readonly voiceStyle: string
  readonly label: string
}

const GROUP_LABEL = {
  default: undefined,
  missing: "officer.voice.group.missing",
  builtin: "officer.voice.group.builtin",
  cloned: "officer.voice.group.cloned",
  trained: "officer.voice.group.trained",
  other: "officer.voice.group.other",
} as const satisfies Record<VoiceGroup, string | undefined>

export const OfficerVoice: Component<{
  agentID: string
  config: () => Record<string, unknown> | undefined
  onChanged?: () => void
}> = (props) => {
  const language = useLanguage()
  const serverSync = useServerSync()
  const global = useGlobal()
  const server = useServer()
  const novaGarb = useNovaGarbStatus()

  const enabled = () => props.config()?.["voice"] === true
  const chosen = () => {
    const name = props.config()?.["voiceName"]
    return typeof name === "string" ? name : ""
  }

  const chosenStyle = () => {
    const style = props.config()?.["voiceStyle"]
    return typeof style === "string" ? style : ""
  }

  const emotional = () => props.config()?.["voiceEmotional"] !== false
  const moodCount = () => deliveries().styles.filter((style) => style.kind === "mood").length

  const always = () => props.config()?.["voiceAlways"] === true

  async function persist(patch: {
    voice?: boolean
    voiceName?: string
    voiceStyle?: string
    voiceEmotional?: boolean
    voiceAlways?: boolean
  }) {
    await serverSync()
      .updateConfig({ agents: { [props.agentID]: patch } } as never)
      .then(() => {
        const current = server.current
        if (current) global.ensureServerCtx(current).agents.refetch()
        props.onChanged?.()
      })
      .catch((error: unknown) => {
        showToast({
          variant: "error",
          title: language.t("officer.voice.toast.failed"),
          description: error instanceof Error ? error.message : String(error),
        })
      })
  }

  const picker = () => voiceChoices(novaGarb.status()?.voices ?? [], novaGarb.status()?.defaultVoice, chosen())
  const optionOf = (choice: VoiceChoice): VoiceOption => {
    const groupKey = GROUP_LABEL[choice.group]
    const group = groupKey === undefined ? "" : language.t(groupKey)
    if (choice.group === "default") {
      const studioDefaultName = picker().studioDefaultName
      return {
        key: "studio-default",
        voiceName: choice.value,
        group,
        label: studioDefaultName
          ? language.t("officer.voice.row.name.defaultNamed", { name: studioDefaultName })
          : language.t("officer.voice.row.name.default"),
      }
    }
    return {
      key: `voice:${choice.value}`,
      voiceName: choice.value,
      group,
      label: choice.isStudioDefault ? language.t("officer.voice.row.name.isDefault", { name: choice.name }) : choice.name,
    }
  }
  const options = (): VoiceOption[] => picker().choices.map(optionOf)
  const current = () => optionOf(picker().current)

  const deliveries = () =>
    styleChoices(
      novaGarb.status()?.styles ?? [],
      novaGarb.status()?.voices ?? [],
      novaGarb.status()?.defaultVoice,
      chosen(),
      chosenStyle(),
    )
  const defaultStyleOption = (): StyleOption => ({
    key: "style-default",
    voiceStyle: VOICE_DEFAULT_STYLE,
    label: language.t("officer.voice.row.style.default"),
  })
  const styleOptions = (): StyleOption[] => [
    defaultStyleOption(),
    ...deliveries().styles.map((style) => ({ key: `style:${style.id}`, voiceStyle: style.id, label: style.name })),
  ]
  const currentStyle = (): StyleOption => {
    const current = deliveries().current
    return current ? { key: `style:${current.id}`, voiceStyle: current.id, label: current.name } : defaultStyleOption()
  }

  const unavailable = () => {
    const status = novaGarb.status()
    if (status === undefined || novaGarb.can("speak")) return undefined
    if (status.state === "off") return language.t("officer.voice.needs.off")
    return status.capabilities["speak"]?.reason ?? status.reason ?? language.t("officer.voice.needs.unavailable")
  }

  return (
    <div class="settings-v2-section">
      <h3 class="settings-v2-section-title">{language.t("officer.voice.title")}</h3>
      <SettingsListV2>
        <SettingsRowV2
          title={language.t("officer.voice.row.enabled.title")}
          description={
            <>
              {language.t("officer.voice.row.enabled.description")}
              <Show when={unavailable()}>
                {(reason) => (
                  <span class="block text-v2-state-fg-warning" data-slot="officer-voice-unavailable">
                    {reason()}
                  </span>
                )}
              </Show>
            </>
          }
          info={language.t("officer.voice.row.enabled.more")}
        >
          <Switch data-action="officer-voice-enabled" checked={enabled()} onChange={(checked) => void persist({ voice: checked })} />
        </SettingsRowV2>
        <Show when={enabled()}>
          <SettingsRowV2
            title={language.t("officer.voice.row.always.title")}
            description={language.t("officer.voice.row.always.description")}
            info={language.t("officer.voice.row.always.more")}
          >
            <Switch
              data-action="officer-voice-always"
              checked={always()}
              onChange={(checked) => void persist({ voiceAlways: checked })}
            />
          </SettingsRowV2>
          <SettingsRowV2
            title={language.t("officer.voice.row.emotional.title")}
            description={
              moodCount() > 0
                ? language.t("officer.voice.row.emotional.description")
                : language.t("officer.voice.row.emotional.none")
            }
            info={language.t("officer.voice.row.emotional.more")}
          >
            <Switch
              data-action="officer-voice-emotional"
              checked={emotional()}
              onChange={(checked) => void persist({ voiceEmotional: checked })}
            />
          </SettingsRowV2>
        </Show>
        <SettingsRowV2
          title={language.t("officer.voice.row.name.title")}
          description={language.t("officer.voice.row.name.description")}
          info={language.t("officer.voice.row.name.more")}
        >
          <SelectV2
            appearance="inline"
            data-action="officer-voice-name"
            options={options()}
            current={current()}
            placement="bottom-end"
            gutter={6}
            value={(option) => option.key}
            label={(option) => option.label}
            groupBy={(option) => option.group}
            onSelect={(option) => {
              if (option) void persist({ voiceName: option.voiceName })
            }}
          />
        </SettingsRowV2>
        <SettingsRowV2
          title={language.t("officer.voice.row.style.title")}
          description={
            deliveries().styles.length > 0
              ? language.t("officer.voice.row.style.description")
              : language.t("officer.voice.row.style.none")
          }
          info={language.t("officer.voice.row.style.more")}
        >
          <SelectV2
            appearance="inline"
            data-action="officer-voice-style"
            options={styleOptions()}
            current={currentStyle()}
            placement="bottom-end"
            gutter={6}
            value={(option) => option.key}
            label={(option) => option.label}
            onSelect={(option) => {
              if (option) void persist({ voiceStyle: option.voiceStyle })
            }}
          />
        </SettingsRowV2>
      </SettingsListV2>
    </div>
  )
}
