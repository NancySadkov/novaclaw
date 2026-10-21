import type { Component, JSX } from "solid-js"
import { createMemo, splitProps } from "solid-js"
import spriteRaw from "./provider-icons/sprite.svg?raw"
import { iconNames, type IconName } from "./provider-icons/types"

let injected = false
const ensureSprite = () => {
  if (injected || typeof document === "undefined") return
  injected = true
  const host = document.createElement("div")
  host.setAttribute("aria-hidden", "true")
  host.style.display = "none"
  host.innerHTML = spriteRaw.replace(/^\s*<\?xml[^>]*\?>\s*/, "")
  document.body.prepend(host)
}

export type ProviderIconProps = JSX.SVGElementTags["svg"] & {
  id: string
}

export const ProviderIcon: Component<ProviderIconProps> = (props) => {
  ensureSprite()
  const [local, rest] = splitProps(props, ["id", "class", "classList"])
  const resolved = createMemo(() => (iconNames.includes(local.id as IconName) ? local.id : "synthetic"))
  return (
    <svg
      data-component="provider-icon"
      {...rest}
      classList={{
        ...local.classList,
        [local.class ?? ""]: !!local.class,
      }}
    >
      <use href={`#${resolved()}`} />
    </svg>
  )
}
