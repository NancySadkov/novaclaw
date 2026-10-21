export function afterFirstPaint(run: () => void): () => void {
  let done = false
  let frame: number | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let cap: ReturnType<typeof setTimeout> | undefined

  const cancel = () => {
    done = true
    if (frame !== undefined) cancelAnimationFrame(frame)
    if (timer !== undefined) clearTimeout(timer)
    if (cap !== undefined) clearTimeout(cap)
    frame = undefined
    timer = undefined
    cap = undefined
  }

  const fire = () => {
    if (done) return
    cancel()
    run()
  }

  const soon = () => {
    timer = setTimeout(fire, 0)
  }

  const paintable =
    typeof requestAnimationFrame === "function" &&
    typeof document !== "undefined" &&
    document.visibilityState === "visible"

  if (!paintable) {
    soon()
    return cancel
  }

  cap = setTimeout(fire, 50)
  frame = requestAnimationFrame(() => {
    frame = undefined
    soon()
  })
  return cancel
}
