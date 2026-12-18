import os from "os"
import path from "path"

export function fromBashDrive(value: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== "win32") return value
  const match = /^\/([A-Za-z])(?:\/(.*))?$/.exec(value)
  return match ? `${match[1]!.toUpperCase()}:/${match[2] ?? ""}` : value
}

export function fromHome(value: string, home: string = os.homedir()): string {
  const match = /^~(?:[/\\](.*))?$/s.exec(value)
  if (match === null) return value
  return match[1] === undefined || match[1] === "" ? home : path.join(home, match[1])
}

export function hostPath(value: string, platform: NodeJS.Platform = process.platform, home: string = os.homedir()): string {
  return fromBashDrive(fromHome(value, home), platform)
}
