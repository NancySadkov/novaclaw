export const TRACK_SECONDS = 144.614
export const BPM = 110
export const BEAT = 60 / BPM
export const BAR = BEAT * 4
export const FIRST_BEAT = 0.052
export const FIRST_DOWNBEAT = FIRST_BEAT + BEAT * 3

export const bar = (index: number) => FIRST_DOWNBEAT + index * BAR

export const CUES = {
  crawl: bar(1),
  risen: bar(8),
  drop: bar(13),
  portal: bar(26),
  dive: bar(32),
  arrive: bar(36),
  credits: bar(37),
  finale: bar(61),
} as const

export const CREDIT_LIFE_BARS = 6

const clamp = (value: number) => Math.min(1, Math.max(0, value))
const smooth = (from: number, to: number, value: number) => {
  const x = clamp((value - from) / (to - from))
  return x * x * (3 - 2 * x)
}

export interface Frame {
  readonly time: number
  readonly fadeIn: number
  readonly fadeOut: number
  readonly eyeRise: number
  readonly eyeOpen: number
  readonly portal: number
  readonly dive: number
  readonly sea: number
  readonly tunnel: number
  readonly ascent: number
  readonly bloom: number
  readonly crawl: number
  readonly beatPulse: number
  readonly barPulse: number
  readonly drums: number
}

export const frameAt = (rawTime: number): Frame => {
  const time = ((rawTime % TRACK_SECONDS) + TRACK_SECONDS) % TRACK_SECONDS
  const beats = (time - FIRST_BEAT) / BEAT
  const beatPhase = beats - Math.floor(beats)
  const bars = (time - FIRST_DOWNBEAT) / BAR
  const barPhase = bars - Math.floor(bars)
  const drums = time < CUES.drop - 0.05 ? 0.25 : time > CUES.finale + BAR * 2 ? 0.4 : 1
  return {
    time,
    fadeIn: smooth(0, 3.2, time),
    fadeOut: 1 - smooth(TRACK_SECONDS - 3.5, TRACK_SECONDS - 0.3, time),
    eyeRise: smooth(0.5, CUES.risen, time),
    eyeOpen: time < CUES.drop ? 0.32 + 0.08 * smooth(CUES.risen, CUES.drop, time) : 0.4 + 0.6 * smooth(CUES.drop, CUES.drop + BEAT * 1.5, time),
    portal: smooth(CUES.portal, CUES.dive, time),
    dive: smooth(CUES.dive, CUES.dive + BAR, time),
    sea: time < CUES.dive + BAR ? 1 : 0,
    tunnel: smooth(CUES.dive + BAR * 0.7, CUES.dive + BAR, time) * (1 - smooth(CUES.arrive - BAR * 0.5, CUES.arrive + BEAT, time)),
    ascent: smooth(CUES.arrive - BAR * 0.5, CUES.arrive + BAR * 0.5, time),
    bloom: smooth(CUES.finale - BAR, CUES.finale + BAR, time),
    crawl: Math.max(0, time - CUES.crawl),
    beatPulse: Math.exp(-7 * beatPhase) * (beats >= 0 ? 1 : 0),
    barPulse: Math.exp(-3.5 * barPhase) * (bars >= 0 ? 1 : 0),
    drums,
  }
}

export interface CreditCue {
  readonly start: number
  readonly end: number
}

export const creditCue = (index: number): CreditCue => {
  const start = bar(37 + index)
  return { start, end: start + CREDIT_LIFE_BARS * BAR }
}

export const creditProgress = (index: number, time: number) => {
  const cue = creditCue(index)
  return (time - cue.start) / (cue.end - cue.start)
}
