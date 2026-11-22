const ALWAYS = new Set(["clipboard-sanitized-write", "notifications"])

export interface PermissionDetails {
  readonly mediaTypes?: readonly string[]
  readonly mediaType?: string
}

export function rendererPermissionAllowed(permission: string, details: PermissionDetails = {}): boolean {
  if (ALWAYS.has(permission)) return true
  if (permission !== "media") return false
  if (details.mediaTypes !== undefined) return details.mediaTypes.length > 0 && details.mediaTypes.every((type) => type === "audio")
  return details.mediaType === "audio"
}
