
export const EMBED_READY = "novaclaw:canvas-ready"

export const EMBED_WRITE = "novaclaw:canvas-write"

export type EmbedMessage =
  | { readonly type: typeof EMBED_READY }
  | { readonly type: typeof EMBED_WRITE; readonly html: string }

export function isEmbedReady(data: unknown, source: unknown, frame: unknown): boolean {
  if (source !== frame || frame === null || frame === undefined) return false
  return typeof data === "object" && data !== null && (data as { type?: unknown }).type === EMBED_READY
}

export function htmlEmbedBootstrap(): string {
  return `<!doctype html>
<meta charset="utf-8">
<title>canvas</title>
<style>html,body{margin:0;height:100%;font:14px/1.5 system-ui,sans-serif}</style>
<script>
(function () {
  function receive(event) {
    // Only our own embedder may write here. Identity, not origin: this frame is sandboxed into an
    // opaque origin, so every such frame reports "null" and origin cannot tell them apart.
    if (event.source !== window.parent) return
    var message = event.data
    if (!message || message.type !== ${JSON.stringify(EMBED_WRITE)} || typeof message.html !== "string") return
    window.removeEventListener("message", receive)
    document.open()
    document.write(message.html)
    document.close()
  }
  window.addEventListener("message", receive)
  window.parent.postMessage({ type: ${JSON.stringify(EMBED_READY)} }, "*")
})()
</script>`
}
