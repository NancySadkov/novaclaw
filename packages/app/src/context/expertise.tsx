import { Show, type JSX, type ParentComponent } from "solid-js"
import { EXPERTISE_ORDER, useSettings, type ExpertiseLevel } from "@/context/settings"

export function useExpertise() {
  const settings = useSettings()
  const level = () => settings.general.expertiseLevel()
  const atLeast = (min: ExpertiseLevel) => EXPERTISE_ORDER[level()] >= EXPERTISE_ORDER[min]
  return {
    level,
    atLeast,
    setLevel: (value: ExpertiseLevel) => settings.general.setExpertiseLevel(value),
  }
}

export const RequiresLevel: ParentComponent<{ min: ExpertiseLevel; fallback?: JSX.Element }> = (props) => {
  const { atLeast } = useExpertise()
  return (
    <Show when={atLeast(props.min)} fallback={props.fallback}>
      {props.children}
    </Show>
  )
}
