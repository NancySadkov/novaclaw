export type SubmitButton = "spinner" | "stop" | "play" | "send"

export const submitButtonOf = (state: {
  readonly working: boolean
  readonly blank: boolean
  readonly resuming: boolean
  readonly stopFlight: boolean
}): SubmitButton =>
  state.stopFlight ? "spinner" : state.working && state.blank ? "stop" : state.resuming ? "play" : "send"
