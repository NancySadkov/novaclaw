export * as Token from "./token"

const CHARS_PER_TOKEN = 4
const CJK_CHARS_PER_TOKEN = 1.5
const PATH_CHARS_PER_TOKEN = 2.2
const STRUCTURED_CHARS_PER_TOKEN = 2.4
const HIGH_ENTROPY_CHARS_PER_TOKEN = 1.2
const OTHER_UNICODE_BYTES_PER_TOKEN = 1.5

const isCjk = (code: number): boolean =>
  (code >= 0x3000 && code <= 0x30ff) ||
  (code >= 0x3400 && code <= 0x4dbf) ||
  (code >= 0x4e00 && code <= 0x9fff) ||
  (code >= 0xac00 && code <= 0xd7af) ||
  (code >= 0xf900 && code <= 0xfaff) ||
  (code >= 0xff00 && code <= 0xffef)

const utf8Bytes = (codePoint: number): number =>
  codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4

const isAsciiWhitespace = (code: number): boolean => code === 0x20 || (code >= 0x09 && code <= 0x0d)
const isAsciiDigit = (code: number): boolean => code >= 0x30 && code <= 0x39

const distinctAscii = (value: string): number => {
  const seen = new Set<number>()
  for (let index = 0; index < value.length; index++) seen.add(value.charCodeAt(index))
  return seen.size
}

const estimateAsciiRun = (value: string): number => {
  if (!value) return 0
  let digits = 0
  let structured = 0
  let path = false
  let base64Alphabet = true
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (isAsciiDigit(code)) digits++
    if (`{}[],:;()<>\"'=`.includes(value[index]!)) structured++
    if (code === 0x2f || code === 0x5c) path = true
    if (
      !(
        (code >= 0x41 && code <= 0x5a) ||
        (code >= 0x61 && code <= 0x7a) ||
        isAsciiDigit(code) ||
        code === 0x2b ||
        code === 0x2f ||
        code === 0x3d ||
        code === 0x5f ||
        code === 0x2d
      )
    )
      base64Alphabet = false
  }
  if (digits === value.length) return value.length
  if (value.length >= 24 && base64Alphabet && distinctAscii(value) >= 8)
    return value.length / HIGH_ENTROPY_CHARS_PER_TOKEN
  if (path || value.includes("://")) return value.length / PATH_CHARS_PER_TOKEN
  if (structured >= 2 && structured / value.length >= 0.08) return value.length / STRUCTURED_CHARS_PER_TOKEN
  return (value.length - digits) / CHARS_PER_TOKEN + digits
}

export const estimate = (input: string): number => {
  if (!input) return 0
  let total = 0
  let ascii = ""
  const flushAscii = () => {
    total += estimateAsciiRun(ascii)
    ascii = ""
  }
  for (let index = 0; index < input.length; ) {
    const codePoint = input.codePointAt(index)!
    const width = codePoint > 0xffff ? 2 : 1
    if (codePoint <= 0x7f) {
      if (isAsciiWhitespace(codePoint)) {
        flushAscii()
        let spaces = 0
        let newlines = 0
        while (index < input.length) {
          const code = input.charCodeAt(index)
          if (!isAsciiWhitespace(code)) break
          if (code === 0x0a || code === 0x0d) newlines++
          else spaces++
          index++
        }
        total += newlines + spaces / (spaces >= 4 ? 8 : CHARS_PER_TOKEN)
        continue
      }
      ascii += input[index]
    } else {
      flushAscii()
      total += isCjk(codePoint) ? 1 / CJK_CHARS_PER_TOKEN : utf8Bytes(codePoint) / OTHER_UNICODE_BYTES_PER_TOKEN
    }
    index += width
  }
  flushAscii()
  return Math.max(0, Math.ceil(total))
}

export const estimateFromChars = (chars: number): number => Math.max(0, Math.round(chars / CHARS_PER_TOKEN))

export const charsFromTokens = (tokens: number): number => Math.max(0, Math.round(tokens * CHARS_PER_TOKEN))

export const MEDIA_PART_TOKENS = 1_500

export const DEFAULT_IMAGE_PATCH_PIXELS = 32
const IMAGE_MIN_PATCHES = 64
const IMAGE_DELIMITER_TOKENS = 2

const resolveImagePatchPixels = (value: number | undefined): number =>
  value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : DEFAULT_IMAGE_PATCH_PIXELS

export const imageTokens = (
  width: number,
  height: number,
  imagePatchPixels: number = DEFAULT_IMAGE_PATCH_PIXELS,
): number => {
  const divisor = resolveImagePatchPixels(imagePatchPixels)
  return (
    IMAGE_DELIMITER_TOKENS + Math.max(IMAGE_MIN_PATCHES, Math.floor(width / divisor) * Math.floor(height / divisor))
  )
}

const MAX_IMAGE_DIMENSION = 100_000
const MAX_IMAGE_PIXELS = 1_000_000_000
const ORDINARY_HEADER_BYTES = 64
const JPEG_HEADER_BYTES = 256 * 1_024

const starts = (bytes: Uint8Array, signature: readonly number[], at = 0): boolean =>
  signature.every((byte, index) => bytes[at + index] === byte)

const saneDimensions = (
  width: number,
  height: number,
): { readonly width: number; readonly height: number } | undefined =>
  Number.isSafeInteger(width) &&
  Number.isSafeInteger(height) &&
  width > 0 &&
  height > 0 &&
  width <= MAX_IMAGE_DIMENSION &&
  height <= MAX_IMAGE_DIMENSION &&
  width * height <= MAX_IMAGE_PIXELS
    ? { width, height }
    : undefined

const decodeBase64Prefix = (b64: string, bytes: number): Uint8Array | undefined => {
  const chars = Math.ceil(bytes / 3) * 4
  const cut = Math.min(b64.length, chars) & ~3
  if (cut < 4) return undefined
  try {
    const binary = atob(b64.slice(0, cut))
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
    return out
  } catch {
    return undefined
  }
}

const base64Payload = (data: string): string | undefined => {
  if (!data.startsWith("data:")) return data
  const comma = data.indexOf(",")
  if (comma < 0 || !data.slice(5, comma).toLowerCase().split(";").includes("base64")) return undefined
  return data.slice(comma + 1)
}

export const imageDimensionsFromHeader = (
  b: Uint8Array,
): { readonly width: number; readonly height: number } | undefined => {
  const u16 = (i: number) => (b[i]! << 8) | b[i + 1]!
  const u32 = (i: number) => ((b[i]! << 24) | (b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!) >>> 0
  const u32le = (i: number) => (b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24)) >>> 0

  if (starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    if (b.length < 24 || u32(8) !== 13 || !starts(b, [0x49, 0x48, 0x44, 0x52], 12)) return undefined
    return saneDimensions(u32(16), u32(20))
  }

  if (starts(b, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || starts(b, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])) {
    if (b.length < 10) return undefined
    return saneDimensions(b[6]! | (b[7]! << 8), b[8]! | (b[9]! << 8))
  }

  if (starts(b, [0x52, 0x49, 0x46, 0x46]) && starts(b, [0x57, 0x45, 0x42, 0x50], 8)) {
    if (b.length < 20 || u32le(4) < 12) return undefined
    const kind = String.fromCharCode(b[12]!, b[13]!, b[14]!, b[15]!)
    const chunkBytes = u32le(16)
    if (chunkBytes > u32le(4) - 12) return undefined
    if (kind === "VP8 " && chunkBytes >= 10 && b.length >= 30 && starts(b, [0x9d, 0x01, 0x2a], 23))
      return saneDimensions((b[26]! | (b[27]! << 8)) & 0x3fff, (b[28]! | (b[29]! << 8)) & 0x3fff)
    if (kind === "VP8L" && chunkBytes >= 5 && b.length >= 25 && b[20] === 0x2f) {
      const bits = b[21]! | (b[22]! << 8) | (b[23]! << 16) | (b[24]! << 24)
      return saneDimensions((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1)
    }
    if (kind === "VP8X" && chunkBytes === 10 && b.length >= 30)
      return saneDimensions(
        (b[24]! | (b[25]! << 8) | (b[26]! << 16)) + 1,
        (b[27]! | (b[28]! << 8) | (b[29]! << 16)) + 1,
      )
    return undefined
  }

  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2
    while (i < b.length) {
      if (b[i] !== 0xff) return undefined
      while (i < b.length && b[i] === 0xff) i++
      if (i >= b.length) return undefined
      const marker = b[i++]!
      if (marker === 0x00 || marker === 0xd9 || marker === 0xda) return undefined
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue
      }
      if (i + 1 >= b.length) return undefined
      const len = u16(i)
      if (len < 2 || i + len > b.length) return undefined
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const components = b[i + 7]
        return components !== undefined && components > 0 && len === 8 + 3 * components
          ? saneDimensions(u16(i + 5), u16(i + 3))
          : undefined
      }
      i += len
    }
    return undefined
  }
  return undefined
}

export const imageDimensionsFromData = (
  data: string,
): { readonly width: number; readonly height: number } | undefined => {
  const b64 = base64Payload(data)
  if (b64 === undefined) return undefined
  const ordinary = decodeBase64Prefix(b64, ORDINARY_HEADER_BYTES)
  if (ordinary === undefined) return undefined
  const bytes = starts(ordinary, [0xff, 0xd8]) ? decodeBase64Prefix(b64, JPEG_HEADER_BYTES) : ordinary
  return bytes === undefined ? undefined : imageDimensionsFromHeader(bytes)
}

const mediaTokens = (item: Record<string, unknown>, imagePatchPixels: number): number => {
  const mime = item["mime"] ?? item["mediaType"]
  if (typeof mime === "string" && !mime.startsWith("image/")) return MEDIA_PART_TOKENS
  const data = item["data"] ?? item["uri"]
  if (typeof data !== "string" || data.length === 0) return MEDIA_PART_TOKENS
  const dim = imageDimensionsFromData(data)
  if (dim === undefined) return MEDIA_PART_TOKENS
  return imageTokens(dim.width, dim.height, imagePatchPixels)
}

const isMediaPart = (item: Record<string, unknown>): boolean => {
  if (item["type"] === "media") return true
  if (item["type"] !== "file") return false
  const mime = item["mime"] ?? item["mediaType"]
  return (
    typeof mime === "string" &&
    (mime.startsWith("image/") || mime.startsWith("audio/") || mime.startsWith("video/") || mime === "application/pdf")
  )
}

export const estimateStructured = (value: unknown, imagePatchPixels: number = DEFAULT_IMAGE_PATCH_PIXELS): number => {
  imagePatchPixels = resolveImagePatchPixels(imagePatchPixels)
  let mediaTokenTotal = 0
  let json: string
  try {
    json =
      JSON.stringify(value, (_key, item: unknown) => {
        if (item !== null && typeof item === "object" && isMediaPart(item as Record<string, unknown>)) {
          mediaTokenTotal += mediaTokens(item as Record<string, unknown>, imagePatchPixels)
          return { ...(item as Record<string, unknown>), data: "", uri: "" }
        }
        return item
      }) ?? ""
  } catch {
    return estimateUnstringifiable(value, imagePatchPixels)
  }
  return estimate(json) + mediaTokenTotal
}

const FALLBACK_MAX_NODES = 100_000
const FALLBACK_SATURATION_TOKENS = Number.MAX_SAFE_INTEGER

const estimateUnstringifiable = (value: unknown, imagePatchPixels: number): number => {
  const stack: unknown[] = [value]
  const seen = new WeakSet<object>()
  let nodes = 0
  let total = 0
  const add = (tokens: number) => {
    total = Math.min(FALLBACK_SATURATION_TOKENS, total + tokens)
  }

  try {
    while (stack.length > 0) {
      if (++nodes > FALLBACK_MAX_NODES) return FALLBACK_SATURATION_TOKENS
      const item = stack.pop()
      if (typeof item === "string") {
        add(estimate(item) + 1)
        continue
      }
      if (item === null || typeof item !== "object") {
        add(estimate(String(item)) + 1)
        continue
      }
      if (seen.has(item)) {
        add(2)
        continue
      }
      seen.add(item)
      const record = item as Record<string, unknown>
      const media = isMediaPart(record)
      if (media) add(mediaTokens(record, imagePatchPixels))
      for (const [key, child] of Object.entries(record)) {
        add(estimate(key) + 1)
        if (!media || (key !== "data" && key !== "uri")) stack.push(child)
      }
      if (total === FALLBACK_SATURATION_TOKENS) return total
    }
    return Math.max(1, total)
  } catch {
    return FALLBACK_SATURATION_TOKENS
  }
}

export function compact(count: number): string {
  if (count >= 1e6) return `${(count / 1e6).toFixed(count >= 1e7 ? 0 : 1)}M`
  if (count >= 1e3) return `${(count / 1e3).toFixed(count >= 1e4 ? 0 : 1)}k`
  return String(count)
}
