import { isReservedAppId } from "./registry"
import type { AppManifest } from "./persisted"


const named = new Set<string>()

export const forgetNamedShadows = (): void => named.clear()

export function unshadowedManifests(manifests: readonly AppManifest[]): AppManifest[] {
  return manifests.filter((manifest) => {
    if (!isReservedAppId(manifest.id)) return true
    if (!named.has(manifest.id)) {
      named.add(manifest.id)
      console.warn(
        `apps: hiding the agent-contributed manifest "${manifest.id}" — that id belongs to a built-in app. ` +
          `It was stored before the id was reserved. Its tile is gone from the launcher, so ask an agent to ` +
          `remove it (DELETE /api/app/${manifest.id}) and register that app under a free id.`,
      )
    }
    return false
  })
}
