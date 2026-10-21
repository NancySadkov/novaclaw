export type OptimisticWrite<T> = {
  readonly set: (value: T) => void
  readonly previous: T
  readonly next: T
  readonly write: Promise<unknown>
  readonly onReverted: (error: unknown) => void
}

export async function applyOptimistic<T>(input: OptimisticWrite<T>): Promise<{ readonly reverted: boolean }> {
  input.set(input.next)
  try {
    await input.write
    return { reverted: false }
  } catch (error) {
    input.set(input.previous)
    input.onReverted(error)
    return { reverted: true }
  }
}
