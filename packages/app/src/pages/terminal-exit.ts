export function shouldKeepExitedTab(exitCode?: number): boolean {
  return exitCode !== undefined && exitCode !== 0
}
