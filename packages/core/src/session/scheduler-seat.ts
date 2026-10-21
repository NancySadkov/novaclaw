export * as SchedulerSeat from "./scheduler-seat"

export const SEAT_REASONS = ["slice-ended", "exited", "stopped"] as const

export type SeatReason = (typeof SEAT_REASONS)[number]

export class SeatReasonError extends Error {
  readonly _tag = "SeatReasonError"
  constructor(readonly attempted: string) {
    super(
      `Refusing to take an officer's model for reason "${attempted}". A seat changes hands only when its ` +
        `slice ends ("slice-ended"), the agent's exit is accepted ("exited"), or the user stops it ` +
        `("stopped"). Anything else — a peer waiting, a tool running, a parent blocked on its child, an ` +
        `operator lowering concurrency — must let the slice run out instead.`,
    )
    this.name = "SeatReasonError"
  }
}

export const seatReason = (candidate: string): SeatReason => {
  const reason = SEAT_REASONS.find((known) => known === candidate)
  if (reason === undefined) throw new SeatReasonError(candidate)
  return reason
}

export interface Transfer {
  readonly sessionID: string
  readonly from: string
  readonly to: string
}

export const transferOf = (input: Transfer): string =>
  `transfer ${input.sessionID}: ${input.from} -> ${input.to}`
