import { observeAncestorReattachment } from "@/utils/dom-reattachment"


export interface ScrollMetrics {
  readonly scrollHeight: number
  readonly scrollTop: number
  readonly clientHeight: number
}

export function isAtBottom(m: ScrollMetrics, tolerance = 1): boolean {
  return m.scrollHeight - m.scrollTop - m.clientHeight <= tolerance
}

export function nextPinned(current: boolean, m: ScrollMetrics): boolean {
  if (m.clientHeight === 0) return current
  if (current) return true
  return isAtBottom(m)
}

const HISTORY_KEYS = new Set(["ArrowUp", "PageUp", "Home"])

export function keyboardUnpins(key: string): boolean {
  return HISTORY_KEYS.has(key)
}

export function createBottomPinController(input: {
  scroller: HTMLElement
  content: HTMLElement
  pinned: () => boolean
  setPinned: (value: boolean) => void
  onPositionChange?: (position: { y: number; pinned: boolean }) => void
  onUserIntent?: () => void
}) {
  let touchY: number | undefined
  let layoutFrame: number | undefined
  const stick = () => {
    if (!input.pinned()) return
    input.scroller.scrollTop = input.scroller.scrollHeight
  }
  const scrollToBottom = () => {
    input.setPinned(true)
    stick()
    input.onPositionChange?.({ y: input.scroller.scrollTop, pinned: true })
  }
  const onScroll = () => {
    const next = nextPinned(input.pinned(), input.scroller)
    input.setPinned(next)
    if (next) stick()
    input.onPositionChange?.({ y: input.scroller.scrollTop, pinned: next })
  }
  const onWheel = (event: WheelEvent) => {
    if (event.deltaY >= 0) return
    input.onUserIntent?.()
    input.setPinned(false)
  }
  const onTouchStart = (event: TouchEvent) => {
    touchY = event.touches[0]?.clientY
  }
  const onTouchMove = (event: TouchEvent) => {
    const y = event.touches[0]?.clientY
    if (y !== undefined && touchY !== undefined && y > touchY) {
      input.onUserIntent?.()
      input.setPinned(false)
    }
    touchY = y
  }
  const onTouchEnd = () => {
    touchY = undefined
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (!keyboardUnpins(event.key)) return
    input.onUserIntent?.()
    input.setPinned(false)
  }
  const onPointerDown = (event: PointerEvent) => {
    if (event.target !== input.scroller) return
    input.onUserIntent?.()
    input.setPinned(false)
  }

  input.scroller.addEventListener("scroll", onScroll)
  input.scroller.addEventListener("wheel", onWheel)
  input.scroller.addEventListener("touchstart", onTouchStart)
  input.scroller.addEventListener("touchmove", onTouchMove)
  input.scroller.addEventListener("touchend", onTouchEnd)
  input.scroller.addEventListener("keydown", onKeyDown)
  input.scroller.addEventListener("pointerdown", onPointerDown)
  const resizeObserver = new ResizeObserver(stick)
  resizeObserver.observe(input.content)
  resizeObserver.observe(input.scroller)
  const mutationObserver = new MutationObserver(() => {
    if (layoutFrame !== undefined) cancelAnimationFrame(layoutFrame)
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = undefined
      stick()
    })
  })
  mutationObserver.observe(input.content, { childList: true, subtree: true, characterData: true, attributes: true })
  const stopObservingReattachment = observeAncestorReattachment(input.scroller, stick)
  stick()
  layoutFrame = requestAnimationFrame(() => {
    layoutFrame = undefined
    stick()
  })

  return {
    stick,
    scrollToBottom,
    dispose() {
      resizeObserver.disconnect()
      mutationObserver.disconnect()
      stopObservingReattachment()
      if (layoutFrame !== undefined) cancelAnimationFrame(layoutFrame)
      input.scroller.removeEventListener("scroll", onScroll)
      input.scroller.removeEventListener("wheel", onWheel)
      input.scroller.removeEventListener("touchstart", onTouchStart)
      input.scroller.removeEventListener("touchmove", onTouchMove)
      input.scroller.removeEventListener("touchend", onTouchEnd)
      input.scroller.removeEventListener("keydown", onKeyDown)
      input.scroller.removeEventListener("pointerdown", onPointerDown)
    },
  }
}

export function navigationTargetIndex(current: number, count: number, offset: number): number | undefined {
  const target = current + offset
  if (target < 0 || target > count) return
  return target
}
