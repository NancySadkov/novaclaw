
export type ConfigWrite = { readonly ok: true } | { readonly ok: false; readonly error: string }

export const writeMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export async function reportedWrite(
  write: () => Promise<unknown>,
  report: (error: string) => void,
): Promise<ConfigWrite> {
  try {
    await write()
    return { ok: true }
  } catch (error) {
    const message = writeMessage(error)
    report(message)
    return { ok: false, error: message }
  }
}
