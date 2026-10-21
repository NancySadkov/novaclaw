import { existsSync } from "node:fs"
import path from "node:path"
import { Shell } from "@novaclaw/core/shell"


const KIT_ROOT = path.join(import.meta.dir, "..", "..", "..", "desktop", "resources", "third-party", "w64devkit")

const prepared = () =>
  existsSync(path.join(KIT_ROOT, "bin", "sh.exe")) && existsSync(path.join(KIT_ROOT, "bin", "gcc.exe"))

export const shippedAgentShellAvailable = process.platform !== "win32" || prepared()

export function useShippedAgentShell(): () => void {
  const saved = process.env.NOVACLAW_W64DEVKIT_PATH
  if (process.platform === "win32") process.env.NOVACLAW_W64DEVKIT_PATH = KIT_ROOT
  Shell.agentDefault.reset()
  return () => {
    if (saved === undefined) delete process.env.NOVACLAW_W64DEVKIT_PATH
    else process.env.NOVACLAW_W64DEVKIT_PATH = saved
    Shell.agentDefault.reset()
  }
}
