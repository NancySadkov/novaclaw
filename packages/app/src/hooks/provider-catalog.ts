import type { NormalizedProviderListResponse } from "@novaclaw/session-ui/context"

const emptyProviderCatalog: NormalizedProviderListResponse = {
  all: new Map(),
  models: new Map(),
  connected: [],
  default: {},
}

type DirectoryCatalog = {
  ready: boolean
  providers: NormalizedProviderListResponse
}

type ProviderCatalogInput = {
  directory?: string
  catalog?: DirectoryCatalog
  global?: NormalizedProviderListResponse
}

export function selectProviderCatalog(input: ProviderCatalogInput) {
  if (input.directory && input.catalog?.ready && input.catalog.providers.connected.length > 0)
    return input.catalog.providers
  return input.global ?? emptyProviderCatalog
}
