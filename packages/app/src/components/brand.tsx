import { Show } from "solid-js"
import { usePlatform } from "@/context/platform"
import { publicAssetUrl } from "@/utils/public-asset"

export function NovaClawWordmark(props: { class?: string; showVersion?: boolean; version?: string }) {
  const platform = usePlatform()
  const version = () => props.version ?? platform.version
  return (
    <span data-component="novaclaw-wordmark" classList={{ [props.class ?? ""]: !!props.class }}>
      <img data-slot="novaclaw-wordmark-logo" src={publicAssetUrl("/logo.png")} alt="NovaClaw" draggable={false} />
      <Show when={props.showVersion && version()}>
        <span data-slot="novaclaw-wordmark-version">v{version()}</span>
      </Show>
    </span>
  )
}
