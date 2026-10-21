
export function isUpstreamWatcherCrash(status: number | null, captured: string): boolean {
  if (status !== 3) return false
  if (!/watcher\.node/.test(captured)) return false
  return !/\(fail\)/.test(captured)
}
