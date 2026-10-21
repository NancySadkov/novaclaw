export * as RequestFootprint from "./footprint"

import type { Message } from "@novaclaw/llm"
import { Token } from "../../util/token"
import { MediaSize } from "./media-size"


export interface Input {
  readonly system: ReadonlyArray<{ readonly text?: string }>
  readonly messages: ReadonlyArray<Message>
  readonly tools: ReadonlyArray<{ readonly name?: string }>
}

export interface Footprint {
  readonly totalBytes: number
  readonly systemBytes: number
  readonly messageBytes: number
  readonly toolBytes: number
  readonly systemPartCount: number
  readonly messageCount: number
  readonly toolCount: number
  readonly toolSharePercent: number
  readonly estimatedTokens: number
  readonly mediaCount: number
  readonly mediaPixels: number
  readonly largestTool?: { readonly name: string; readonly bytes: number }
}

const DATA_URI = /"(data:[^";,]*;base64,[A-Za-z0-9+/=]+)"/g
const mediaFreeJson = (json: string): { readonly text: string; readonly media: number; readonly pixels: number } => {
  let media = 0
  let pixels = 0
  const text = json.replace(DATA_URI, (_match, uri: string) => {
    media++
    pixels += MediaSize.pixelsFromDataUri(uri) ?? 0
    return '""'
  })
  return { text, media, pixels }
}

const measureValue = (
  value: unknown,
): { readonly bytes: number; readonly media: number; readonly pixels: number } => {
  try {
    const json = JSON.stringify(value)
    if (json === undefined) return { bytes: 0, media: 0, pixels: 0 }
    const stripped = mediaFreeJson(json)
    return { bytes: Buffer.byteLength(stripped.text, "utf8"), media: stripped.media, pixels: stripped.pixels }
  } catch {
    return { bytes: 0, media: 0, pixels: 0 }
  }
}

const nameOf = (tool: { readonly name?: string }): string => tool.name ?? "(unnamed)"

type ElementMeasurement = { readonly bytes: number; readonly media: number; readonly pixels: number }

const measureElements = (elements: ReadonlyArray<unknown>): ElementMeasurement =>
  elements.reduce<ElementMeasurement>(
    (total, element) => {
      const measured = measureValue(element)
      return {
        bytes: total.bytes + measured.bytes,
        media: total.media + measured.media,
        pixels: total.pixels + measured.pixels,
      }
    },
    { bytes: 0, media: 0, pixels: 0 },
  )

export const measure = (input: Input): Footprint => {
  const system = measureElements(input.system)
  const messages = measureElements(input.messages)
  const tools = input.tools.map((tool) => ({ tool, measured: measureValue(tool) }))
  const systemBytes = system.bytes
  const messageBytes = messages.bytes
  const toolBytes = tools.reduce((total, entry) => total + entry.measured.bytes, 0)
  const totalBytes = systemBytes + messageBytes + toolBytes
  let largestTool: Footprint["largestTool"]
  for (const entry of tools) {
    const bytes = entry.measured.bytes
    if (largestTool === undefined || bytes > largestTool.bytes) largestTool = { name: nameOf(entry.tool), bytes }
  }

  return {
    totalBytes,
    systemBytes,
    messageBytes,
    toolBytes,
    systemPartCount: input.system.length,
    messageCount: input.messages.length,
    toolCount: input.tools.length,
    toolSharePercent: totalBytes === 0 ? 0 : Math.round((toolBytes / totalBytes) * 100),
    estimatedTokens: Token.estimateFromChars(totalBytes),
    mediaCount: messages.media,
    mediaPixels: messages.pixels,
    ...(largestTool === undefined ? {} : { largestTool }),
  }
}

export const attributes = (footprint: Footprint) => ({
  "request.bytes.total": footprint.totalBytes,
  "request.bytes.system": footprint.systemBytes,
  "request.bytes.messages": footprint.messageBytes,
  "request.bytes.tools": footprint.toolBytes,
  "request.count.system": footprint.systemPartCount,
  "request.count.messages": footprint.messageCount,
  "request.count.tools": footprint.toolCount,
  "request.tools.share.percent": footprint.toolSharePercent,
  "request.tokens.estimated": footprint.estimatedTokens,
  "request.count.media": footprint.mediaCount,
  "request.media.pixels": footprint.mediaPixels,
  "request.tools.largest.bytes": footprint.largestTool?.bytes ?? 0,
})
