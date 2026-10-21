import { createMemo, createSignal, onCleanup, onMount, type Accessor } from "solid-js"
import { usePlatform, type SupervisorPhase } from "@/context/platform"

export function useSupervisorPhase(): {
  phase: Accessor<SupervisorPhase | undefined>
  gaveUp: Accessor<boolean>
  starting: Accessor<boolean>
} {
  const platform = usePlatform()
  const [phase, setPhase] = createSignal<SupervisorPhase | undefined>()

  onMount(() => {
    const api = platform.supervisor
    if (!api) return
    const unsubscribe = api.subscribe((state) => setPhase(state))
    void api.getState().then(
      (state) => setPhase((current) => current ?? state),
      () => undefined, // a supervisor that cannot answer is reported by its absence, never a fake phase
    )
    onCleanup(unsubscribe)
  })

  const gaveUp = createMemo(() => phase()?.phase === "gave-up")
  const starting = createMemo(() => phase()?.phase === "starting")
  return { phase, gaveUp, starting }
}
