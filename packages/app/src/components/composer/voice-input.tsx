import { Icon } from "@novaclaw/ui/v2/icon"
import { IconButtonV2 } from "@novaclaw/ui/v2/icon-button-v2"
import { Spinner } from "@novaclaw/ui/spinner"
import { TooltipV2 } from "@novaclaw/ui/v2/tooltip-v2"
import { type Component, type JSX, Show, createSignal, onCleanup } from "solid-js"
import { useLanguage } from "@/context/language"
import { useServerSDK } from "@/context/server-sdk"
import { novaGarbTranscribe } from "@/utils/novagarb-api"
import { useNovaGarbStatus } from "@/utils/novagarb-status"
import { showToast } from "@/utils/toast"
import { MicrophoneError, createVoiceRecorder, type VoiceRecorder } from "@/utils/voice-recorder"

type Phase = "idle" | "recording" | "transcribing"

export const MIN_RECORDING_SECONDS = 0.4

export const ComposerVoiceInput: Component<{
  onText: (text: string) => void
  disabled?: boolean
  style?: JSX.CSSProperties
  recorder?: VoiceRecorder
}> = (props) => {
  const language = useLanguage()
  const sdk = useServerSDK()
  const novaGarb = useNovaGarbStatus()
  const recorder = props.recorder ?? createVoiceRecorder()
  const [phase, setPhase] = createSignal<Phase>("idle")

  onCleanup(() => recorder.cancel())

  const explain = (title: string, description?: string) =>
    showToast({ variant: "error", title, ...(description ? { description } : {}) })

  const start = async () => {
    try {
      await recorder.start()
      setPhase("recording")
    } catch (error) {
      const failure = error instanceof MicrophoneError ? error.failure : "unsupported"
      explain(language.t("prompt.voice.failed.title"), language.t(`prompt.voice.failed.${failure}`))
    }
  }

  const finish = async () => {
    setPhase("transcribing")
    try {
      const recording = await recorder.stop()
      if (!recording || recording.seconds < MIN_RECORDING_SECONDS) return
      const heard = await novaGarbTranscribe(sdk().server.http, recording.blob, recording.name)
      const text = heard.text.trim()
      if (text.length === 0) {
        showToast({ title: language.t("prompt.voice.nothingHeard") })
        return
      }
      props.onText(text)
    } catch (error) {
      explain(language.t("prompt.voice.failed.title"), error instanceof Error ? error.message : String(error))
    } finally {
      setPhase("idle")
    }
  }

  const toggle = () => {
    if (phase() === "idle") void start()
    else if (phase() === "recording") void finish()
  }

  const label = () =>
    phase() === "recording"
      ? language.t("prompt.voice.stop")
      : phase() === "transcribing"
        ? language.t("prompt.voice.transcribing")
        : language.t("prompt.voice.start")

  return (
    <Show when={novaGarb.can("transcribe")}>
      <TooltipV2 placement="top" value={label()}>
        <IconButtonV2
          data-action="prompt-voice"
          data-phase={phase()}
          type="button"
          icon={
            phase() === "transcribing" ? (
              <Spinner class="size-4" />
            ) : (
              <Icon name={phase() === "recording" ? "stop" : "microphone"} />
            )
          }
          variant={phase() === "recording" ? "contrast" : "ghost-muted"}
          class="size-7 rounded-md p-[6px] text-v2-icon-icon-muted"
          classList={{ "!text-v2-state-fg-danger": phase() === "recording" }}
          style={props.style}
          onClick={toggle}
          disabled={props.disabled || phase() === "transcribing"}
          aria-label={label()}
          aria-pressed={phase() === "recording"}
        />
      </TooltipV2>
    </Show>
  )
}
