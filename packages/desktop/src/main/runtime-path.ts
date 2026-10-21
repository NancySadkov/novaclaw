import { basename, dirname, join } from "node:path"

export function mainRuntimeDirectory(input: {
  readonly packaged: boolean
  readonly appPath: string
  readonly moduleDirectory: string
}) {
  if (input.packaged) return join(input.appPath, "out", "main")
  return basename(input.moduleDirectory) === "chunks" ? dirname(input.moduleDirectory) : input.moduleDirectory
}
