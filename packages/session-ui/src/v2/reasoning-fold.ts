
export type ReasoningFoldMode = "collapsed" | "live" | "open"

export const reasoningOpenDefault = (mode: ReasoningFoldMode, completed: boolean, settled = true): boolean => {
  switch (mode) {
    case "open":
      return true
    case "collapsed":
      return false
    case "live":
      return !completed || !settled
  }
}

export const reasoningGoesInReceipt = (input: {
  readonly half?: "work" | "answer"
  readonly hasTiming: boolean
}): boolean => input.half !== "answer" && input.hasTiming

export const toolOpenDefault = (mode: ReasoningFoldMode): boolean => mode === "open"
