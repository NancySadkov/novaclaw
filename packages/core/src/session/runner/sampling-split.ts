
const GENERATION_KEYS: Record<string, string> = {
  temperature: "temperature",
  top_p: "topP",
  topP: "topP",
  top_k: "topK",
  topK: "topK",
  max_tokens: "maxTokens",
  maxTokens: "maxTokens",
  maxOutputTokens: "maxTokens",
  frequency_penalty: "frequencyPenalty",
  frequencyPenalty: "frequencyPenalty",
  presence_penalty: "presencePenalty",
  presencePenalty: "presencePenalty",
  seed: "seed",
  stop: "stop",
}

export function splitModelSampling(body: Record<string, unknown>): {
  generation: Record<string, unknown>
  http: Record<string, unknown>
} {
  const generation: Record<string, unknown> = {}
  const http: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(body)) {
    if (value === undefined) continue
    const mapped = GENERATION_KEYS[key]
    if (mapped !== undefined) generation[mapped] = value
    else http[key] = value
  }
  return { generation, http }
}
