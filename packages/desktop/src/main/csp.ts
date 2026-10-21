
export const rendererCspDirectives = (themePreloadSha256: string): Readonly<Record<string, readonly string[]>> => ({
  "default-src": ["'self'", "nc:", "data:", "blob:", "http:", "https:", "ws:", "wss:"],
  "script-src": ["'self'", "nc:", `'sha256-${themePreloadSha256}'`, "'wasm-unsafe-eval'"],
  "style-src": ["'self'", "nc:", "data:", "blob:", "'unsafe-inline'"],
  "worker-src": ["'self'", "nc:", "blob:"],
  "frame-src": ["'self'", "nc:", "data:", "blob:"],
  "object-src": ["'none'"],
  "base-uri": ["'none'"],
  "form-action": ["'none'"],
  "frame-ancestors": ["'none'"],
})

export const CSP_HEADER = "Content-Security-Policy"

export function rendererCsp(themePreloadSha256: string): string {
  if (!themePreloadSha256)
    throw new Error("renderer CSP: the theme-preload sha256 is empty — the build define did not reach the main process")
  return Object.entries(rendererCspDirectives(themePreloadSha256))
    .map(([name, sources]) => `${name} ${sources.join(" ")}`)
    .join("; ")
}

export function parseCsp(policy: string): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const directive of policy.split(";")) {
    const [name, ...sources] = directive.trim().split(/\s+/).filter(Boolean)
    if (!name) continue
    out[name.toLowerCase()] = sources
  }
  return out
}
