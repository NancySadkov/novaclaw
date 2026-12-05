export * as AnnouncedTool from "./announced-tool"

export const TAIL_CHARS = 240

export const DEFAULT_PHRASES: readonly string[] = [
  ":\\s*$",
  "(?:^|[.!?]\\s|\\n)\\s*(?:first,?\\s+|now,?\\s+|next,?\\s+|ok(?:ay)?,?\\s+)?(?:let me(?!\\s+know)|i(?:'|’)?ll|i will|i am going to|i(?:'|’)?m going to|next,? i)\\b[^.!?\\n]*[.!?]?\\s*$",
  "(?:我(?:现在|先|接下来|将|要|会|来)|让我|接下来我?|下面我?)(?:先|将|要|会|来|就)?(?:调用|使用|运行|执行|读取|查看|打开|写入|创建|编辑|修改|检查|搜索|列出)[^。！？!?\\n]*[。！？!?]?\\s*$",
  "(?:^|[.!?]\\s|\\n)\\s*(?:d'abord,?\\s+|maintenant,?\\s+)?(?:je vais|laissez-moi|laisse-moi|je m'apprête à|je commence par|je m'en vais)\\s[^.!?\\n]*[.!?]?\\s*$",
  "(?:^|[.!?]\\s|\\n)\\s*(?:primero,?\\s+|ahora,?\\s+)?(?:voy a|déjame|dejame|permíteme|permiteme|procedo a|empezaré por|empezare por|comenzaré por|comenzare por)\\s[^.!?\\n]*[.!?]?\\s*$",
  "(?:^|[.!?]\\s|\\n)\\s*(?:сейчас\\s+|сначала\\s+|теперь\\s+)?(?:я\\s+)?(?:вызову|использую|запущу|выполню|прочитаю|открою|запишу|создам|проверю|посмотрю|начну\\s+с|давай(?:те)?\\s+я)[^.!?\\n]*[.!?]?\\s*$",
]

export const compiled = (phrases: readonly string[]): readonly RegExp[] =>
  phrases.flatMap((phrase) => {
    if (phrase.trim() === "") return []
    try {
      return [new RegExp(phrase, "iu")]
    } catch {
      return []
    }
  })

export const invalidPhrases = (phrases: readonly string[]): readonly string[] =>
  phrases.filter((phrase) => {
    if (phrase.trim() === "") return false
    try {
      new RegExp(phrase, "iu")
      return false
    } catch {
      return true
    }
  })

export const announces = (text: string, phrases: readonly string[] = DEFAULT_PHRASES): string | undefined => {
  const tail = text.trim().slice(-TAIL_CHARS)
  if (tail === "") return undefined
  for (const pattern of compiled(phrases)) {
    const found = pattern.exec(tail)
    if (found) return found[0].trim() || tail.slice(-40)
  }
  return undefined
}
