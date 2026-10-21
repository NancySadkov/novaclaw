export * as ComputerCoordinates from "./coordinates"


export type Space = "normalized-1000" | "normalized-1" | "pixels"

const axisMax = (space: Space): number | undefined =>
  space === "normalized-1000" ? 1000 : space === "normalized-1" ? 1 : undefined

export interface Point {
  readonly x: number
  readonly y: number
}

export interface Viewport {
  readonly width: number
  readonly height: number
}

export type ConversionError =
  | { readonly kind: "not-finite"; readonly axis: "x" | "y"; readonly value: number }
  | { readonly kind: "viewport-invalid"; readonly viewport: Viewport }
  | {
      readonly kind: "out-of-range"
      readonly axis: "x" | "y"
      readonly value: number
      readonly max: number
      readonly alsoValidAs: ReadonlyArray<Space>
    }

export type Conversion = { readonly ok: true; readonly point: Point } | { readonly ok: false; readonly error: ConversionError }

const otherSpacesAccepting = (value: number, extent: number, declared: Space): ReadonlyArray<Space> => {
  const spaces: Space[] = ["normalized-1", "normalized-1000", "pixels"]
  return spaces.filter((space) => {
    if (space === declared) return false
    const max = axisMax(space) ?? extent
    return value >= 0 && value <= max
  })
}

export const toPixels = (point: Point, space: Space, viewport: Viewport): Conversion => {
  if (!Number.isFinite(point.x)) return { ok: false, error: { kind: "not-finite", axis: "x", value: point.x } }
  if (!Number.isFinite(point.y)) return { ok: false, error: { kind: "not-finite", axis: "y", value: point.y } }
  if (
    !Number.isFinite(viewport.width) ||
    !Number.isFinite(viewport.height) ||
    viewport.width <= 0 ||
    viewport.height <= 0
  )
    return { ok: false, error: { kind: "viewport-invalid", viewport } }

  const max = axisMax(space)
  const limits = { x: max ?? viewport.width, y: max ?? viewport.height }
  for (const axis of ["x", "y"] as const) {
    const value = point[axis]
    const extent = axis === "x" ? viewport.width : viewport.height
    if (value < 0 || value > limits[axis])
      return {
        ok: false,
        error: {
          kind: "out-of-range",
          axis,
          value,
          max: limits[axis],
          alsoValidAs: otherSpacesAccepting(value, extent, space),
        },
      }
  }

  if (space === "pixels") return { ok: true, point: { x: Math.round(point.x), y: Math.round(point.y) } }
  const divisor = max as number
  return {
    ok: true,
    point: {
      x: Math.round((point.x / divisor) * viewport.width),
      y: Math.round((point.y / divisor) * viewport.height),
    },
  }
}

export const fromPixels = (point: Point, space: Space, viewport: Viewport): Conversion => {
  if (
    !Number.isFinite(viewport.width) ||
    !Number.isFinite(viewport.height) ||
    viewport.width <= 0 ||
    viewport.height <= 0
  )
    return { ok: false, error: { kind: "viewport-invalid", viewport } }
  if (space === "pixels") return toPixels(point, "pixels", viewport)
  const max = axisMax(space) as number
  return {
    ok: true,
    point: { x: (point.x / viewport.width) * max, y: (point.y / viewport.height) * max },
  }
}

export const sniffSpace = (point: Point, viewport: Viewport): ReadonlyArray<Space> => {
  const spaces: Space[] = ["normalized-1", "normalized-1000", "pixels"]
  return spaces.filter((space) => {
    const max = axisMax(space)
    const limitX = max ?? viewport.width
    const limitY = max ?? viewport.height
    return point.x >= 0 && point.x <= limitX && point.y >= 0 && point.y <= limitY
  })
}

export const withinBox = (
  point: Point,
  box: { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number },
): boolean => point.x >= box.x1 && point.x <= box.x2 && point.y >= box.y1 && point.y <= box.y2
