import { type Component, Index, createSignal } from "solid-js"

export type KnobKind = "value" | "low" | "high"

export interface Knob {
  readonly id: string
  readonly kind: KnobKind
  readonly position: number
  readonly label: string
  readonly valueText: string
}

export const CLICK_PX = 3
const KEY_STEP = 0.01
const KEY_STEP_LARGE = 0.1
const TRACK = "#5b5670"
const LIT = "#f4f1fb"

const clamp01 = (value: number) => Math.max(0, Math.min(1, value))

export const limitKnob = (knobs: readonly Knob[], id: string, position: number): number => {
  const low = knobs.find((knob) => knob.kind === "low")?.position ?? 0
  const high = knobs.find((knob) => knob.kind === "high")?.position ?? 1
  const kind = knobs.find((knob) => knob.id === id)?.kind
  if (kind === "low") return Math.max(0, Math.min(high, position))
  if (kind === "high") return Math.max(low, Math.min(1, position))
  return Math.max(low, Math.min(high, position))
}

export const toBack = (order: readonly string[], id: string): string[] => [id, ...order.filter((item) => item !== id)]

const knobStyle = (kind: KnobKind) =>
  kind === "value"
    ? { width: "14px", height: "14px", "border-radius": "9999px", background: LIT, border: "2px solid #000" }
    : {
        width: "10px",
        height: "18px",
        "border-radius": "3px",
        border: `1px solid ${LIT}`,
        background: `linear-gradient(90deg, ${kind === "low" ? "#000 50%, #fff 50%" : "#fff 50%, #000 50%"})`,
      }

export const FeltSlider: Component<{
  action: string
  knobs: readonly Knob[]
  disabled?: boolean
  onDrag: (id: string, position: number) => void
  onDrop: (id: string, position: number) => void
}> = (props) => {
  let track: HTMLDivElement | undefined
  const [order, setOrder] = createSignal<string[]>([])
  const ordered = () => {
    const known = order().filter((id) => props.knobs.some((knob) => knob.id === id))
    const rest = props.knobs
      .filter((knob) => !known.includes(knob.id))
      .sort((left, right) => (left.kind === "value" ? 1 : 0) - (right.kind === "value" ? 1 : 0))
      .map((knob) => knob.id)
    return [...rest, ...known]
  }
  const positionAt = (clientX: number) => {
    const box = track?.getBoundingClientRect()
    if (box === undefined || box.width <= 0) return 0
    return clamp01((clientX - box.left) / box.width)
  }
  const low = () => props.knobs.find((knob) => knob.kind === "low")?.position ?? 0
  const high = () => props.knobs.find((knob) => knob.kind === "high")?.position ?? 1
  const clamps = () => props.knobs.some((knob) => knob.kind !== "value")

  const follow = (id: string, target: HTMLElement, event: PointerEvent, click?: () => void) => {
    const startX = event.clientX
    let moved = false
    let last = limitKnob(props.knobs, id, positionAt(event.clientX))
    try {
      target.setPointerCapture?.(event.pointerId)
    } catch {}
    const move = (next: PointerEvent) => {
      if (Math.abs(next.clientX - startX) > CLICK_PX) moved = true
      if (!moved) return
      last = limitKnob(props.knobs, id, positionAt(next.clientX))
      props.onDrag(id, last)
    }
    const up = () => {
      target.removeEventListener("pointermove", move)
      target.removeEventListener("pointerup", up)
      target.removeEventListener("pointercancel", up)
      if (moved) props.onDrop(id, last)
      else click?.()
    }
    target.addEventListener("pointermove", move)
    target.addEventListener("pointerup", up)
    target.addEventListener("pointercancel", up)
  }

  return (
    <div
      ref={track}
      data-slot={`${props.action}-track`}
      class="relative h-5 min-w-0 flex-1 cursor-pointer touch-none select-none"
      classList={{ "pointer-events-none opacity-40": props.disabled === true }}
      onPointerDown={(event) => {
        const value = props.knobs.find((knob) => knob.kind === "value")
        if (value === undefined || event.button !== 0) return
        const position = limitKnob(props.knobs, value.id, positionAt(event.clientX))
        props.onDrag(value.id, position)
        follow(value.id, event.currentTarget, event, () => props.onDrop(value.id, position))
      }}
    >
      <div class="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full" style={{ background: clamps() ? TRACK : LIT }} />
      <div
        data-slot={`${props.action}-segment`}
        class="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full"
        style={{ left: `${low() * 100}%`, width: `${Math.max(0, high() - low()) * 100}%`, background: LIT }}
      />
      <Index each={props.knobs}>
        {(knob) => (
          <div
            role="slider"
            tabIndex={props.disabled ? -1 : 0}
            data-action={`${props.action}-${knob().id}`}
            data-kind={knob().kind}
            data-position={knob().position.toFixed(4)}
            aria-label={knob().label}
            aria-valuemin={0}
            aria-valuemax={1}
            aria-valuenow={Number(knob().position.toFixed(4))}
            aria-valuetext={knob().valueText}
            title={`${knob().label}: ${knob().valueText}`}
            class="absolute top-1/2 cursor-grab shadow-[0_0_0_1px_rgba(0,0,0,.35)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#d4af37] active:cursor-grabbing"
            style={{
              left: `${knob().position * 100}%`,
              transform: "translate(-50%, -50%)",
              "z-index": String(ordered().indexOf(knob().id) + 1),
              ...knobStyle(knob().kind),
            }}
            onPointerDown={(event) => {
              if (event.button !== 0) return
              event.stopPropagation()
              follow(knob().id, event.currentTarget, event, () => setOrder(toBack(ordered(), knob().id)))
            }}
            onKeyDown={(event) => {
              const step = event.shiftKey ? KEY_STEP_LARGE : KEY_STEP
              const delta = event.key === "ArrowRight" || event.key === "ArrowUp" ? step : event.key === "ArrowLeft" || event.key === "ArrowDown" ? -step : 0
              const to = event.key === "Home" ? 0 : event.key === "End" ? 1 : undefined
              if (delta === 0 && to === undefined) return
              event.preventDefault()
              props.onDrop(knob().id, limitKnob(props.knobs, knob().id, to ?? knob().position + delta))
            }}
          />
        )}
      </Index>
    </div>
  )
}
