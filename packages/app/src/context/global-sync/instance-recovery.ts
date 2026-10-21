export interface InstanceRecovery {
  register(name: string, run: () => Promise<unknown>): void
  sweep(): Promise<void>
  failures(): readonly InstanceRecoveryFailure[]
  names(): readonly string[]
}

export interface InstanceRecoveryFailure {
  readonly name: string
  readonly error: unknown
}

export function createInstanceRecovery(): InstanceRecovery {
  const registered = new Map<string, () => Promise<unknown>>()
  let failures: InstanceRecoveryFailure[] = []
  return {
    register(name, run) {
      registered.set(name, run)
    },
    sweep() {
      const settled = [...registered].map(([name, run]) =>
        Promise.resolve()
          .then(run)
          .then(
            () => undefined,
            (error: unknown) => ({ name, error }),
          ),
      )
      return Promise.all(settled).then((outcomes) => {
        failures = outcomes.filter((outcome): outcome is InstanceRecoveryFailure => outcome !== undefined)
      })
    },
    failures: () => failures,
    names: () => [...registered.keys()],
  }
}
