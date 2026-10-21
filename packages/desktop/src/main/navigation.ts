
export const RENDERER_PROTOCOL = "nc"
export const RENDERER_HOST = "renderer"

export type RendererOrigin = {
  readonly devUrl: string | undefined
}

export function isRendererUrl(value: string | undefined, origin: RendererOrigin, html = false) {
  if (!value || !URL.canParse(value)) return false
  const url = new URL(value)
  if (html && !url.pathname.endsWith(".html")) return false
  if (url.protocol === `${RENDERER_PROTOCOL}:` && url.host === RENDERER_HOST) return true
  const { devUrl } = origin
  if (!devUrl || !URL.canParse(devUrl)) return false
  return url.origin === new URL(devUrl).origin
}

export type NavigationVerdict = "allow" | "external" | "block"

export function classifyNavigation(target: string, origin: RendererOrigin): NavigationVerdict {
  if (isRendererUrl(target, origin)) return "allow"
  if (!URL.canParse(target)) return "block"
  const { protocol } = new URL(target)
  return protocol === "http:" || protocol === "https:" ? "external" : "block"
}

export function createNavigationGuard(deps: {
  origin: () => RendererOrigin
  openExternal: (url: string) => void
  log: (message: string, url: string) => void
}) {
  return (event: { preventDefault: () => void }, target: string) => {
    const verdict = classifyNavigation(target, deps.origin())
    if (verdict === "allow") return
    event.preventDefault()
    deps.log(`refused main-frame navigation (${verdict})`, target)
    if (verdict === "external") deps.openExternal(target)
  }
}
