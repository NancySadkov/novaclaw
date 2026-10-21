import { writeSync } from "node:fs"

const EAGAIN_RETRIES = 1000

export function writeDiagnostic(text: string): void {
  const bytes = Buffer.from(text, "utf8")
  let offset = 0
  for (let attempt = 0; offset < bytes.length && attempt < EAGAIN_RETRIES; attempt++) {
    try {
      offset += writeSync(2, bytes, offset, bytes.length - offset)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === "EAGAIN") continue
      if (code === "EPIPE") return
      try {
        process.stderr.write(bytes.subarray(offset))
      } catch {
        /* nothing left to try */
      }
      return
    }
  }
}
