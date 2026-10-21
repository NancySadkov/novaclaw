import { InfoPopoverV2 } from "@novaclaw/ui/v2/info-popover-v2"
import type { JSX } from "solid-js"

export function SettingsExplainV2(props: { readonly label: string; readonly children: JSX.Element }) {
  return <InfoPopoverV2 label={props.label}>{props.children}</InfoPopoverV2>
}
