
export const HTML_EMBED_SANDBOX = "allow-scripts"

import { HTML_EMBED_CSP, htmlEmbedCspMeta } from "@novaclaw/schema/html-embed"

export { HTML_EMBED_CSP, htmlEmbedCspMeta }

export function htmlEmbedLanguage(language: string | undefined) {
  return language?.toLowerCase() === "html"
}

export function htmlEmbedForBlock(block: {
  mode: string
  language?: string
  complete?: boolean
  src: string
}): { html: string } | undefined {
  if (block.mode !== "code") return undefined
  if (!htmlEmbedLanguage(block.language)) return undefined
  if (!block.complete) return undefined
  return { html: `${htmlEmbedCspMeta()}\n${block.src}` }
}
