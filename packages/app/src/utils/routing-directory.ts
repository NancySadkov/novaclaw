
export interface RoutablePath {
  readonly home?: string
  readonly directory?: string
}

export const scopedDirectory = (path: RoutablePath | undefined): string => path?.directory || path?.home || ""

export const instanceGlobalDirectory = (path: RoutablePath | undefined): string => path?.home || path?.directory || ""

export interface DirectoryResolvable {
  readonly sync: { readonly data: { readonly path?: RoutablePath } }
  readonly sdk: {
    readonly client: { readonly path: { readonly get: () => Promise<{ readonly data?: RoutablePath }> } }
  }
}

export async function resolveInstanceGlobalDirectory(ctx: DirectoryResolvable): Promise<string> {
  const known = instanceGlobalDirectory(ctx.sync.data.path)
  if (known) return known
  const fetched = await ctx.sdk.client.path.get().then((response) => response.data)
  return instanceGlobalDirectory(fetched)
}
