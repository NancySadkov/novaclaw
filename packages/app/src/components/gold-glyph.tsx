import { Component } from "solid-js"

export const GoldGlyph: Component<{ name: string; class?: string }> = (props) => (
  <img
    src={`/assets/skin/glyphs/${props.name}.png`}
    alt=""
    draggable={false}
    class={`shrink-0 select-none object-contain [filter:drop-shadow(0_0_8px_rgba(216,171,75,0.25))] ${props.class ?? "size-5"}`}
  />
)
