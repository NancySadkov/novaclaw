import { sameDirectory } from "@/utils/path-key"

export function rowsForDirectory<T>(
  page: { readonly directory: string; readonly rows: readonly T[] } | undefined,
  directory: string | undefined,
): readonly T[] | undefined {
  if (!page || directory === undefined) return undefined
  return sameDirectory(page.directory, directory) ? page.rows : undefined
}
