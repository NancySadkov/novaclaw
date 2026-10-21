export const MANIFEST_ROUTE_TARGETS = {
  contacts: "/tasks",
  models: "/models",
  files: "/files",
  projects: "/projects",
  debug: "/debug",
  terminal: "/terminal",
} as const satisfies Record<string, `/${string}`>

export type ManifestRouteId = keyof typeof MANIFEST_ROUTE_TARGETS

export const MANIFEST_ROUTE_IDS = Object.freeze(Object.keys(MANIFEST_ROUTE_TARGETS) as ManifestRouteId[])

export function isManifestRouteId(value: string): value is ManifestRouteId {
  return Object.hasOwn(MANIFEST_ROUTE_TARGETS, value)
}

export function manifestRoutePath(value: string): (typeof MANIFEST_ROUTE_TARGETS)[ManifestRouteId] | undefined {
  return isManifestRouteId(value) ? MANIFEST_ROUTE_TARGETS[value] : undefined
}
