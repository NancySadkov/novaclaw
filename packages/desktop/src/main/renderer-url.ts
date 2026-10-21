export function resolveRendererDevUrl(packaged: boolean, inherited: string | undefined) {
  if (packaged) return undefined
  return inherited
}
