export * as Shell from "./shell"

import path from "path"

import { readFileSync, statSync } from "fs"
import * as osModule from "node:os"
import { Flag } from "./flag/flag"
import { bundledToolFile, bundledToolRoot } from "./bundled-tool"
import { FSUtil } from "./fs-util"
import { WindowsGit } from "./windows-git"
import { which } from "./util/which"

export { SIGKILL_TIMEOUT_MS, descendants, descendantsOf, killTree, killTreeSync } from "./util/kill-tree"
export type { KillTreeOptions, KillTreeTarget } from "./util/kill-tree"

const META: Record<string, { login?: boolean; posix?: boolean; ps?: boolean }> = {
  bash: { login: true, posix: true },
  dash: { login: true, posix: true },
  fish: { login: true },
  ksh: { login: true, posix: true },
  nu: {},
  powershell: { ps: true },
  pwsh: { ps: true },
  sh: { login: true, posix: true },
  zsh: { login: true, posix: true },
}

function stat(file: string) {
  return statSync(file, { throwIfNoEntry: false }) ?? undefined
}

function full(file: string) {
  if (process.platform !== "win32") return file
  const shell = FSUtil.windowsPath(file)
  if (path.win32.dirname(shell) !== ".") {
    return shell
  }
  return which(shell) || shell
}

function meta(file: string) {
  return META[name(file)]
}

function rooted(file: string) {
  return path.isAbsolute(FSUtil.windowsPath(file))
}

function resolve(file: string) {
  const shell = full(file)
  if (rooted(shell)) {
    if (stat(shell)?.isFile()) return shell
    return
  }
  return which(shell) ?? undefined
}

function select(file: string | undefined) {
  if (file) {
    const shell = resolve(file)
    if (shell) return shell
  }
  return fallback()
}

export function w64devkitRoot() {
  if (process.platform !== "win32") return
  const root = bundledToolRoot("w64devkit", Flag.NOVACLAW_W64DEVKIT_PATH)
  if (!root) throw new Error("NovaClaw's bundled w64devkit is missing. Restore the third-party/w64devkit folder.")
  const shell = path.join(root, "bin", "sh.exe")
  const gcc = path.join(root, "bin", "gcc.exe")
  if (stat(shell)?.isFile() && stat(gcc)?.isFile()) return root
  throw new Error(`NovaClaw's bundled w64devkit is incomplete: ${root}`)
}

export function w64devkitShell() {
  const root = w64devkitRoot()
  return root ? path.join(root, "bin", "sh.exe") : undefined
}

export function imagemagickRoot() {
  const root = bundledToolRoot("imagemagick", Flag.NOVACLAW_IMAGEMAGICK_PATH)
  if (root) {
    const binary = path.join(root, process.platform === "win32" ? "magick.exe" : "magick")
    if (stat(binary)?.isFile()) return root
  }
  if (process.platform === "win32")
    throw new Error(
      "NovaClaw's bundled ImageMagick is missing or incomplete. Restore the third-party/imagemagick folder.",
    )
}

export function imagemagick() {
  const root = imagemagickRoot()
  return root ? path.join(root, process.platform === "win32" ? "magick.exe" : "magick") : undefined
}

export function toolchainEnv(file: string, base: NodeJS.ProcessEnv = process.env): Record<string, string> | undefined {
  if (process.platform !== "win32") return
  const root = w64devkitRoot()
  const key =
    Object.keys(base)
      .reverse()
      .find((item) => item.toLowerCase() === "path") ?? "PATH"
  const existing = base[key]
  const bin = root ? path.join(root, "bin") : undefined
  const inKit = root
    ? FSUtil.windowsPath(file)
        .toLowerCase()
        .startsWith(`${FSUtil.windowsPath(root).toLowerCase()}\\`)
    : false
  const magick = imagemagickRoot()
  const ripgrep = bundledToolFile("ripgrep", "rg.exe", process.env.NOVACLAW_RIPGREP_PATH)
  if (!ripgrep || !stat(ripgrep)?.isFile())
    throw new Error("NovaClaw's bundled ripgrep is missing. Restore the third-party/ripgrep folder.")
  const search = path.dirname(ripgrep)
  const git = WindowsGit.commandDirectory()
  const paths = inKit ? [bin, git, search, magick, existing] : [git, bin, search, magick, existing]
  const value = Array.from(new Set(paths.filter((item): item is string => Boolean(item)))).join(path.delimiter)
  if (!value) return
  return {
    PATH: value,
    ...(root ? { W64DEVKIT_HOME: root, W64DEVKIT: readVersion(root) } : {}),
    ...(magick ? { MAGICK_HOME: magick, MAGICK_CONFIGURE_PATH: magick } : {}),
  }
}

function readVersion(root: string) {
  try {
    return statSync(path.join(root, "VERSION.txt"), { throwIfNoEntry: false })?.isFile()
      ? readFileSync(path.join(root, "VERSION.txt"), "utf8").trim()
      : "embedded"
  } catch {
    return "embedded"
  }
}

function fallback() {
  if (process.platform === "darwin") return "/bin/zsh"
  const bash = which("bash")
  if (bash) return bash
  return "/bin/sh"
}

export function name(file: string) {
  if (process.platform === "win32") return path.win32.parse(FSUtil.windowsPath(file)).name.toLowerCase()
  return path.basename(file).toLowerCase()
}

export function login(file: string) {
  if (process.platform === "win32") return false
  return meta(file)?.login === true
}

export function posix(file: string) {
  return meta(file)?.posix === true
}

export function pipefail(file: string) {
  if (name(file) === "bash") return true
  if (process.platform !== "win32") return false
  const kit = bundledToolRoot("w64devkit", Flag.NOVACLAW_W64DEVKIT_PATH)
  return kit !== undefined && FSUtil.windowsPath(file).toLowerCase().startsWith(`${FSUtil.windowsPath(kit).toLowerCase()}\\`)
}

const MSYS_DRIVE = /(?:^|[\s"'=(;|&<>])\/([a-zA-Z])\//

export function driveMisread(
  command: string,
  shell: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (platform !== "win32" || !posix(shell)) return
  const match = MSYS_DRIVE.exec(command)
  if (!match) return
  const drive = match[1]!
  return `This shell is not MSYS: /${drive}/... is the folder ${drive.toUpperCase()}:\\${drive}\\... on the current drive, not drive ${drive.toUpperCase()}:. Write drive paths as ${drive.toUpperCase()}:/...`
}

export function ps(file: string) {
  return meta(file)?.ps === true
}

export function args(file: string, command: string, cwd: string) {
  const n = name(file)
  if (n === "nu" || n === "fish") return ["-c", command]
  if (n === "zsh") {
    return [
      "-l",
      "-c",
      `
        [[ -f ~/.zshenv ]] && source ~/.zshenv >/dev/null 2>&1 || true
        [[ -f "\${ZDOTDIR:-$HOME}/.zshrc" ]] && source "\${ZDOTDIR:-$HOME}/.zshrc" >/dev/null 2>&1 || true
        cd -- "$1"
        eval ${JSON.stringify(command)}
      `,
      "novaclaw",
      cwd,
    ]
  }
  if (n === "bash") {
    return [
      "-l",
      "-c",
      `
        shopt -s expand_aliases
        [[ -f ~/.bashrc ]] && source ~/.bashrc >/dev/null 2>&1 || true
        cd -- "$1"
        eval ${JSON.stringify(command)}
      `,
      "novaclaw",
      cwd,
    ]
  }
  if (n === "cmd") return ["/c", command]
  if (ps(file)) return ["-NoProfile", "-Command", command]
  return ["-c", command]
}

let defaultPreferred: string | undefined
let defaultAgent: string | undefined

export function agentDefault(): string {
  defaultAgent ??= (() => {
    if (process.platform === "win32") return w64devkitShell()!
    return which("bash") ?? "/bin/sh"
  })()
  return defaultAgent
}
agentDefault.reset = () => {
  defaultAgent = undefined
}

let platformCache: AgentPlatform | undefined

export interface AgentPlatform {
  readonly os: string
  readonly kernelRelease: string
  readonly arch: string
}

// The host's own answer, never the agent shell's. Asking the shell made this value depend on a
// subprocess winning its race with boot, and a probe that lost answered with the host anyway — so
// one unchanged machine reported two different platforms, and each flip re-announced the system
// prompt of every officer (2026-10-16: "Msys 3.6.10-710e5275.x86_64 / x86_64" for days, then
// "Windows_NT 10.0.26200 / x64" on the next build). The prompt names the shell on its own line; the
// shell does not get to name the operating system.
export function agentPlatform(): AgentPlatform {
  platformCache ??= {
    os: osModule.type(),
    kernelRelease: osModule.release(),
    arch: osModule.arch(),
  }
  return platformCache
}
agentPlatform.reset = () => {
  platformCache = undefined
}

export function preferred() {
  defaultPreferred ??= process.platform === "win32" ? w64devkitShell()! : select(process.env.SHELL)
  return defaultPreferred
}
preferred.reset = () => {
  defaultPreferred = undefined
}
