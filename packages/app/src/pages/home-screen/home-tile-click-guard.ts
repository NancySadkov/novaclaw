type PointerStart = {
  pointerID: number
  x: number
  y: number
}

export function createHomeTileClickGuard(travel = 10) {
  let pointer: PointerStart | undefined
  let dragged = false

  return {
    begin(next: PointerStart) {
      pointer = next
      dragged = false
    },
    move(next: PointerStart) {
      if (!pointer || pointer.pointerID !== next.pointerID) return
      if (Math.hypot(next.x - pointer.x, next.y - pointer.y) <= travel) return
      dragged = true
    },
    end(pointerID: number) {
      if (!pointer || pointer.pointerID !== pointerID) return false
      pointer = undefined
      return true
    },
    clear(pointerID?: number) {
      if (pointerID !== undefined && pointer !== undefined && pointer.pointerID !== pointerID) return
      pointer = undefined
      dragged = false
    },
    shouldSuppress() {
      return dragged
    },
  }
}
