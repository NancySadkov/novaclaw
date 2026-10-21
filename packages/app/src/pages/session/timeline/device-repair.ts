import type { NovaclawClient } from "@novaclaw/sdk/v2/client"

export const unpinSessionDevice = (client: NovaclawClient, sessionID: string) =>
  client.v2.session.update({ sessionID, device: null })
