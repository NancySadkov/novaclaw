import path from "path"

export const LAUNCHER_ENV_SCRUB = [
  "NOVACLAW_RIPGREP_PATH",
  "NOVACLAW_W64DEVKIT_PATH",
  "NOVACLAW_PORTABLE_GIT_PATH",
  "NOVACLAW_IMAGEMAGICK_PATH",
  "NOVACLAW_CLIENT",
  "NOVACLAW_EXPERIMENTAL_ICON_DISCOVERY",
  "NOVACLAW_EXPERIMENTAL_FILEWATCHER",
  "NOVACLAW_DISABLE_CHANNEL_DB",
  "MAGICK_HOME",
  "MAGICK_CONFIGURE_PATH",
] as const

export function scrubLauncherEnv(env: NodeJS.ProcessEnv = process.env) {
  const removed: string[] = []
  for (const name of LAUNCHER_ENV_SCRUB) {
    if (name in env) {
      delete env[name]
      removed.push(name)
    }
  }
  return removed
}

export function launcherInjectedNames(serverTsSource: string): string[] {
  const names = new Set<string>()
  for (const match of serverTsSource.matchAll(/^\s*(?:[\w.]+\.)?(NOVACLAW_[A-Z0-9_]+)\s*[:=](?!=)/gm)) {
    names.add(match[1])
  }
  return [...names].sort()
}

export const DESKTOP_SERVER_TS = path.join(import.meta.dir, "..", "..", "..", "desktop", "src", "main", "server.ts")
