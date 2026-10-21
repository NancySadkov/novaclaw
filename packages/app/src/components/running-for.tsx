import { createSignal, onCleanup, Show } from "solid-js"
import { useLanguage } from "@/context/language"
import { formatElapsed } from "@/utils/elapsed"

export function RunningFor(props: { startedAt: number | undefined }) {
  const language = useLanguage()
  const [now, setNow] = createSignal(Date.now())
  const timer = setInterval(() => setNow(Date.now()), 1_000)
  onCleanup(() => clearInterval(timer))

  return (
    <Show when={typeof props.startedAt === "number" && Number.isFinite(props.startedAt) ? props.startedAt : undefined}>
      {(startedAt) => (
        <span>{language.t("session.activity.runningFor", { elapsed: formatElapsed(startedAt(), now()) })}</span>
      )}
    </Show>
  )
}
