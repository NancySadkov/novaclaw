import { createEffect, createSignal, on, onCleanup, Show, type Component } from "solid-js"
import { createStore } from "solid-js/store"
import { Persist, persisted } from "@/utils/persist"

const START = { x: 12, y: 8 }

type Place = { readonly x: number; readonly y: number }

export const clampPlace = (place: Place, box: { width: number; height: number }, own: { width: number; height: number }): Place => ({
  x: Math.round(Math.max(0, Math.min(place.x, Math.max(0, box.width - own.width)))),
  y: Math.round(Math.max(0, Math.min(place.y, Math.max(0, box.height - own.height)))),
})

export const PULSE_MS = 900

export const PULSE: Keyframe[] = [
  { transform: "scale(1)", boxShadow: "0 0 0 0 rgba(212,175,55,0)", offset: 0 },
  { transform: "scale(1.14)", boxShadow: "0 0 22px 6px rgba(212,175,55,.55)", offset: 0.32 },
  { transform: "scale(0.97)", boxShadow: "0 0 10px 2px rgba(212,175,55,.3)", offset: 0.6 },
  { transform: "scale(1.05)", boxShadow: "0 0 14px 3px rgba(212,175,55,.35)", offset: 0.78 },
  { transform: "scale(1)", boxShadow: "0 0 0 0 rgba(212,175,55,0)", offset: 1 },
]

const stillPreferred = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true

export const EmotionCapsule: Component<{ emotion: string; title: string; face?: string; beat?: string }> = (props) => {
  const [saved, setSaved] = persisted(Persist.global("emotion-capsule"), createStore<Place>({ ...START }))
  const [dragging, setDragging] = createSignal<Place | undefined>(undefined)
  const place = () => dragging() ?? (Number.isFinite(saved.x) && Number.isFinite(saved.y) ? saved : START)
  const setPlace = (next: Place) => setDragging(next)
  let element: HTMLDivElement | undefined
  let grab: { dx: number; dy: number; pointer: number } | undefined

  const move = (event: PointerEvent) => {
    if (!grab || !element?.parentElement) return
    const box = element.parentElement.getBoundingClientRect()
    setPlace(
      clampPlace(
        { x: event.clientX - box.left - grab.dx, y: event.clientY - box.top - grab.dy },
        box,
        element.getBoundingClientRect(),
      ),
    )
  }
  const drop = () => {
    if (!grab) return
    grab = undefined
    const next = place()
    setSaved({ x: next.x, y: next.y })
    setDragging(undefined)
  }
  onCleanup(drop)
  createEffect(
    on(
      () => props.beat,
      (beat) => {
        if (beat === undefined || element === undefined || typeof element.animate !== "function" || stillPreferred()) return
        element.getAnimations?.().forEach((running) => running.cancel())
        element.animate(PULSE, { duration: PULSE_MS, easing: "cubic-bezier(.22,1,.36,1)" })
      },
      { defer: true },
    ),
  )

  return (
    <div
      ref={(el) => (element = el)}
      data-component="emotion-capsule"
      data-face={props.face === undefined ? undefined : ""}
      class="absolute z-10 cursor-grab touch-none select-none border border-v2-border-border-base bg-v2-background-bg-layer-01 text-xs font-semibold uppercase tracking-wide text-v2-text-text-muted shadow-sm active:cursor-grabbing"
      classList={{ "rounded-full px-3 py-1": props.face === undefined, "overflow-hidden rounded-xl p-0": props.face !== undefined }}
      style={{ left: `${place().x}px`, top: `${place().y}px` }}
      title={props.title}
      onPointerDown={(event) => {
        if (event.button !== 0 || !element) return
        const own = element.getBoundingClientRect()
        grab = { dx: event.clientX - own.left, dy: event.clientY - own.top, pointer: event.pointerId }
        element.setPointerCapture(event.pointerId)
        event.preventDefault()
      }}
      onPointerMove={move}
      onPointerUp={drop}
      onPointerCancel={drop}
      onLostPointerCapture={drop}
    >
      <Show when={props.face} fallback={props.emotion}>
        {(face) => (
          <img
            data-slot="emotion-face"
            src={face()}
            alt={props.emotion}
            draggable={false}
            class="pointer-events-none block h-24 w-24 object-cover"
          />
        )}
      </Show>
    </div>
  )
}
