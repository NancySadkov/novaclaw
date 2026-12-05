
export type ReasoningFoldMode = "collapsed" | "open"

export const foldOpenDefault = (mode: ReasoningFoldMode): boolean => mode === "open"
