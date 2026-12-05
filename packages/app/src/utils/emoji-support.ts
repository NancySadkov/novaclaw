const FONT = '32px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif'
const MISSING_GLYPH = "\u{10FFFD}"
const REFERENCE = "\u{1F600}"
const SPLIT_RATIO = 1.5
const TOLERANCE_PX = 0.5

export type Measure = (text: string) => number

const canvasMeasure = (): Measure | undefined => {
  try {
    const context = document.createElement("canvas").getContext("2d")
    if (!context) return undefined
    context.font = FONT
    return (text) => context.measureText(text).width
  } catch {
    return undefined
  }
}

export const drawableBy = (measure: Measure | undefined) => {
  if (measure === undefined) return () => true
  const missing = measure(MISSING_GLYPH)
  const reference = measure(REFERENCE)
  if (!(reference > 0) || Math.abs(reference - missing) <= TOLERANCE_PX) return () => true
  const known = new Map<string, boolean>()
  return (emoji: string): boolean => {
    const cached = known.get(emoji)
    if (cached !== undefined) return cached
    const width = measure(emoji)
    const drawable =
      /\p{Regional_Indicator}/u.test(emoji) ||
      (Math.abs(width - missing) > TOLERANCE_PX && width <= reference * SPLIT_RATIO)
    known.set(emoji, drawable)
    return drawable
  }
}

let shared: ((emoji: string) => boolean) | undefined

export const emojiDrawable = (emoji: string): boolean => (shared ??= drawableBy(canvasMeasure()))(emoji)
