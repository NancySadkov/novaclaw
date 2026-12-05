import { For, Show, onMount } from "solid-js"
import type { SessionMessage } from "@novaclaw/sdk/v2"
import { useMarked } from "@novaclaw/ui/context/marked"
import { useI18n } from "@novaclaw/ui/context/i18n"

export interface TurnSound {
  readonly key: string
  readonly path: string
  readonly name: string
}

export const turnSounds = (messages: readonly SessionMessage[]): readonly TurnSound[] =>
  messages.flatMap((message) =>
    message.type === "assistant"
      ? (message.sounds ?? []).map((sound, index) => ({ key: `${message.id}:${index}`, path: sound.path, name: sound.name }))
      : [],
  )

function SoundCard(props: { sound: TurnSound }) {
  const marked = useMarked()
  let label!: HTMLSpanElement
  onMount(() => marked.resolveFile()?.play?.(props.sound.path, label, { autoplay: false }))
  return (
    <div data-slot="native-sound">
      <span data-slot="native-sound-name" ref={label}>
        {props.sound.name}
      </span>
    </div>
  )
}

export function TurnSounds(props: { messages: readonly SessionMessage[] }) {
  const i18n = useI18n()
  const sounds = () => turnSounds(props.messages)
  return (
    <Show when={sounds().length > 0}>
      <div data-slot="native-sounds" aria-label={i18n.t("ui.transcript.sounds")}>
        <For each={sounds()}>{(sound) => <SoundCard sound={sound} />}</For>
      </div>
    </Show>
  )
}
