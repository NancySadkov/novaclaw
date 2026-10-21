import { Filesystem } from "@/util/filesystem"

export function resolveRunRoot() {
  return Filesystem.resolve(process.cwd())
}
