import { execFile } from "node:child_process"
import { userInfo } from "node:os"

export type Run = (command: string, args: readonly string[]) => Promise<string>

const WINDOWS_LOOKUP = [
  "$name = (Get-LocalUser -Name $env:USERNAME -ErrorAction SilentlyContinue).FullName",
  "if (-not $name) { $name = (Get-ChildItem 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Authentication\\LogonUI\\SessionData' -ErrorAction SilentlyContinue | ForEach-Object { Get-ItemProperty $_.PSPath } | Where-Object { $_.LoggedOnSAMUser -like \"*\\$env:USERNAME\" } | Select-Object -First 1).LoggedOnDisplayName }",
  "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
  "$name",
].join("; ")

const run: Run = (command, args) =>
  new Promise((resolve) => {
    execFile(command, [...args], { encoding: "utf8", timeout: 10_000, windowsHide: true }, (error, stdout) =>
      resolve(error ? "" : stdout),
    )
  })

export const fromPasswd = (line: string): string => line.split(":")[4]?.split(",")[0] ?? ""

export const meaningful = (found: string, login: string): string | undefined => {
  const name = found.trim()
  if (name === "" || name.toLocaleLowerCase() === login.trim().toLocaleLowerCase()) return undefined
  return name
}

export const lookup = async (platform: NodeJS.Platform, login: string, runner: Run = run): Promise<string | undefined> => {
  const found =
    platform === "win32"
      ? await runner("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_LOOKUP])
      : platform === "darwin"
        ? await runner("id", ["-F"])
        : fromPasswd((await runner("getent", ["passwd", login])).trim())
  return meaningful(found, login)
}

let cached: Promise<string | undefined> | undefined

export const accountName = (): Promise<string | undefined> => {
  if (cached !== undefined) return cached
  let login = ""
  try {
    login = userInfo().username
  } catch {}
  cached = lookup(process.platform, login).catch(() => undefined)
  return cached
}
