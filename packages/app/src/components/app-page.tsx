import { Show, splitProps, type Component, type JSX } from "solid-js"
import { GoldGlyph } from "@/components/gold-glyph"

export const AppPage: Component<JSX.HTMLAttributes<HTMLDivElement>> = (props) => {
  const [local, rest] = splitProps(props, ["class", "children"])
  return (
    <div
      {...rest}
      data-component="app-page"
      class={`min-h-0 min-w-0 flex-1 self-stretch bg-v2-background-bg-base text-v2-text-text-base ${local.class ?? ""}`}
    >
      {local.children}
    </div>
  )
}

export const AppPageHeader: Component<{
  glyph?: string
  title: JSX.Element
  hint?: JSX.Element
  dense?: boolean
  children?: JSX.Element
}> = (props) => (
  <div
    data-component="app-page-header"
    class="flex items-center border-b border-v2-border-border-base px-4"
    classList={{ "gap-3 py-2.5": !props.dense, "gap-2 py-3": props.dense }}
  >
    <Show when={props.glyph}>{(name) => <GoldGlyph name={name()} class={props.dense ? "size-5" : "size-6"} />}</Show>
    <span
      class="font-semibold"
      classList={{ "text-[15px]": !props.dense, "text-[14px] text-v2-text-text-base": props.dense }}
    >
      {props.title}
    </span>
    <Show when={props.hint !== undefined}>
      <span
        class="text-v2-text-text-faint"
        classList={{ "min-w-0 flex-1 truncate text-xs": !props.dense, "text-[12px]": props.dense }}
      >
        {props.hint}
      </span>
    </Show>
    {props.children}
  </div>
)
