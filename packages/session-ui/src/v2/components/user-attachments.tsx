import { For, Show, createSignal } from "solid-js"
import { useI18n } from "@novaclaw/ui/context/i18n"

export interface AttachedFile {
  readonly uri: string
  readonly mime?: string | undefined
  readonly name?: string | undefined
}

const LOADABLE_SOURCE = /^(data:image\/|https?:|blob:)/i

export const isShownImage = (file: AttachedFile): boolean =>
  (file.mime ?? "").toLowerCase().startsWith("image/") && LOADABLE_SOURCE.test(file.uri)

export function UserAttachments(props: {
  readonly files?: readonly AttachedFile[] | undefined
  readonly agents?: readonly { readonly name: string }[] | undefined
}) {
  const i18n = useI18n()
  const files = () => props.files ?? []
  const images = () => files().filter(isShownImage)
  const others = () => files().filter((file) => !isShownImage(file))
  const label = (file: AttachedFile) => file.name ?? file.mime ?? i18n.t("ui.message.attachment.alt")
  return (
    <>
      <Show when={images().length > 0}>
        <div data-slot="native-user-images">
          <For each={images()}>{(file) => <AttachedImage file={file} label={label(file)} />}</For>
        </div>
      </Show>
      <Show when={others().length > 0 || (props.agents?.length ?? 0) > 0}>
        <div data-slot="native-user-attachments">
          <For each={others()}>{(file) => <span data-slot="native-chip">{label(file)}</span>}</For>
          <For each={props.agents ?? []}>{(agent) => <span data-slot="native-chip">@{agent.name}</span>}</For>
        </div>
      </Show>
    </>
  )
}

function AttachedImage(props: { readonly file: AttachedFile; readonly label: string }) {
  const [expanded, setExpanded] = createSignal(false)
  const [broken, setBroken] = createSignal(false)
  return (
    <Show when={!broken()} fallback={<span data-slot="native-chip">{props.label}</span>}>
      <button
        type="button"
        data-slot="native-user-image"
        data-expanded={expanded() ? "" : undefined}
        aria-expanded={expanded()}
        title={props.label}
        onClick={() => setExpanded((open) => !open)}
      >
        <img src={props.file.uri} alt={props.label} loading="lazy" decoding="async" onError={() => setBroken(true)} />
      </button>
    </Show>
  )
}
