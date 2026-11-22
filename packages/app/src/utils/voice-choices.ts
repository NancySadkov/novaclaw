import type { NovaGarbVoice, NovaGarbVoiceStyle } from "@/utils/novagarb-api"

export const VOICE_DEFAULT_STYLE = ""

export interface StyleChoices {
  readonly styles: readonly NovaGarbVoiceStyle[]
  readonly current: NovaGarbVoiceStyle | undefined
}

export function styleChoices(
  styles: readonly NovaGarbVoiceStyle[],
  voices: readonly NovaGarbVoice[],
  studioDefaultVoice: string | undefined,
  storedVoiceName: string | undefined,
  storedStyle: string | undefined,
): StyleChoices {
  const chosenVoice = storedVoiceName?.trim() || studioDefaultVoice || ""
  const engine = voices.find((voice) => voice.id === chosenVoice || voice.name === chosenVoice)?.engine
  const offered = engine === undefined ? styles : styles.filter((style) => style.engine === engine)
  const wanted = storedStyle?.trim() ?? ""
  return { styles: offered, current: wanted === "" ? undefined : offered.find((style) => style.id === wanted) }
}

export const VOICE_GROUPS = ["default", "missing", "builtin", "cloned", "trained", "other"] as const
export type VoiceGroup = (typeof VOICE_GROUPS)[number]

export const STUDIO_DEFAULT_VOICE = ""

export interface VoiceChoice {
  readonly value: string
  readonly name: string
  readonly group: VoiceGroup
  readonly isStudioDefault: boolean
}

export interface VoiceChoices {
  readonly choices: readonly VoiceChoice[]
  readonly studioDefaultName?: string
  readonly current: VoiceChoice
}

const groupOfKind = (kind: string): VoiceGroup => {
  const known = kind.trim().toLowerCase()
  if (known === "builtin" || known === "built-in") return "builtin"
  if (known === "cloned" || known === "trained") return known
  return "other"
}

const isVoice = (voice: NovaGarbVoice, idOrName: string) => voice.id === idOrName || voice.name === idOrName

export function voiceChoices(
  voices: readonly NovaGarbVoice[],
  studioDefaultVoice: string | undefined,
  storedVoiceName: string | undefined,
): VoiceChoices {
  const chosen = storedVoiceName?.trim() ?? ""
  const studioDefault = studioDefaultVoice ? voices.find((voice) => isVoice(voice, studioDefaultVoice)) : undefined
  const followStudio: VoiceChoice = { value: STUDIO_DEFAULT_VOICE, name: "", group: "default", isStudioDefault: false }
  const reported = voices.map(
    (voice): VoiceChoice => ({
      value: voice.id,
      name: voice.name,
      group: groupOfKind(voice.kind),
      isStudioDefault: voice === studioDefault,
    }),
  )
  const chosenReported = voices.find((voice) => isVoice(voice, chosen))
  const missing: VoiceChoice[] =
    chosen !== "" && chosenReported === undefined
      ? [{ value: chosen, name: chosen, group: "missing", isStudioDefault: false }]
      : []
  const choices = [followStudio, ...missing, ...reported].sort(
    (left, right) => VOICE_GROUPS.indexOf(left.group) - VOICE_GROUPS.indexOf(right.group),
  )
  const current =
    chosen === ""
      ? followStudio
      : (choices.find((choice) => choice.value === (chosenReported?.id ?? chosen)) ?? followStudio)
  return {
    choices,
    ...(studioDefault ? { studioDefaultName: studioDefault.name } : {}),
    current,
  }
}
