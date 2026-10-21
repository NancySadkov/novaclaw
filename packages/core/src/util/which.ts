import fs from "node:fs"
import path from "node:path"
import { Global } from "../global"

export function which(cmd: string, env?: NodeJS.ProcessEnv): string | null {
  if (!cmd) return null
  const base = env?.PATH ?? env?.Path ?? process.env.PATH ?? process.env.Path ?? ""
  const dirs = base.split(path.delimiter).filter((dir) => dir.length > 0)
  dirs.push(Global.Path.bin)
  const win32 = process.platform === "win32"
  const pathExt = env?.PATHEXT ?? env?.PathExt ?? process.env.PATHEXT ?? process.env.PathExt
  const extensions = win32 ? (pathExt ?? ".COM;.EXE;.BAT;.CMD").split(";").filter((ext) => ext.length > 0) : []
  const lower = cmd.toLowerCase()
  const complete = win32 && extensions.some((ext) => lower.endsWith(ext.toLowerCase()))
  const names = win32 ? (complete ? [cmd] : []).concat(extensions.map((ext) => cmd + ext)) : [cmd]
  const roots = cmd.includes("/") || (win32 && cmd.includes("\\")) ? [""] : dirs
  for (const dir of roots) {
    for (const name of names) {
      const candidate = dir ? path.join(dir, name) : path.resolve(name)
      if (executable(candidate, win32)) return candidate
    }
  }
  return null
}

function executable(file: string, win32: boolean): boolean {
  try {
    if (!fs.statSync(file).isFile()) return false
    if (!win32) fs.accessSync(file, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}
