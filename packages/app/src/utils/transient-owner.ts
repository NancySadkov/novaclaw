import { createRoot } from "solid-js"

export function withTransientOwner<T>(work: () => Promise<T>): Promise<T> {
  return createRoot((dispose) => {
    let started: Promise<T>
    try {
      started = work()
    } catch (error) {
      dispose()
      return Promise.reject(error) as Promise<T>
    }
    return started.finally(dispose)
  })
}
