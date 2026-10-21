import { Show, createUniqueId, type Component, type JSX } from "solid-js"
import { ControlLabelContext } from "@novaclaw/ui/v2/control-label"
import { useExpertise } from "@/context/expertise"
import type { ExpertiseLevel } from "@/context/settings"
import { SettingsExplainV2 } from "../explain"

export interface SettingsRowV2Props {
  title: string | JSX.Element
  description?: string | JSX.Element
  info?: JSX.Element
  minLevel?: ExpertiseLevel
  children: JSX.Element
}

export const SettingsRowV2: Component<SettingsRowV2Props> = (props) => {
  const { atLeast } = useExpertise()
  const titleId = createUniqueId()
  const copy = () => (
    <>
      <div id={titleId} data-slot="settings-v2-row-title">
        {props.title}
        <Show when={props.info}>
          <SettingsExplainV2 label={typeof props.title === "string" ? props.title : titleId}>
            {props.info}
          </SettingsExplainV2>
        </Show>
      </div>
      <Show when={props.description !== undefined}>
        <div data-slot="settings-v2-row-description">{props.description}</div>
      </Show>
    </>
  )
  return (
    <Show when={!props.minLevel || atLeast(props.minLevel)}>
      <div data-component="settings-v2-row">
        <div data-slot="settings-v2-row-copy">{copy()}</div>
        <div data-slot="settings-v2-row-control">
          <ControlLabelContext.Provider value={titleId}>{props.children}</ControlLabelContext.Provider>
        </div>
      </div>
    </Show>
  )
}
