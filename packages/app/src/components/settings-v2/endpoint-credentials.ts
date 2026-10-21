
import { endpointKey } from "@novaclaw/schema/endpoint"

export const endpointCredentialPatch = (input: {
  readonly url: string | undefined
  readonly next: string
}): Record<string, string> | undefined => {
  const key = endpointKey(input.url)
  if (key === undefined) return undefined
  return { [key]: input.next.trim() }
}
