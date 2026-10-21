import { describe, expect, test } from "bun:test"
import { vendorLabelKey } from "./model-tooltip"


const OPENAI = "model.provider.openai"

describe("vendorLabelKey — the reported defect", () => {
  test("holo3.1 is not OpenAI, by id, by name, and as the picker actually calls it", () => {
    expect(vendorLabelKey("holo3.1", "holo3.1")).not.toBe(OPENAI)
    expect(vendorLabelKey("Holo-3.1-35B-A3B-NVFP4", "Holo-3.1-35B-A3B-NVFP4")).not.toBe(OPENAI)
    expect(vendorLabelKey("holo3.1", "Holo-3.1-35B-A3B-NVFP4")).not.toBe(OPENAI)
  })

  test("and it claims no vendor at all, so the tooltip shows the model's name alone", () => {
    expect(vendorLabelKey("holo3.1", "Holo-3.1-35B-A3B-NVFP4")).toBeUndefined()
  })
})

describe("vendorLabelKey — the true positives the guess exists for", () => {
  test("o1 through o4 still resolve when they are the model, not a substring of one", () => {
    for (const id of ["o1", "o1-preview", "o1-mini", "o3", "o3-mini", "o4-mini"]) {
      expect(vendorLabelKey(id, id)).toBe(OPENAI)
    }
  })

  test("gpt matches MID-WORD on purpose — chatgpt-4o-latest is a real OpenAI model id", () => {
    expect(vendorLabelKey("chatgpt-4o-latest", "ChatGPT-4o")).toBe(OPENAI)
    expect(vendorLabelKey("gpt-4o", "GPT-4o")).toBe(OPENAI)
    expect(vendorLabelKey("gpt-oss-120b", "gpt-oss-120B")).toBe(OPENAI)
  })

  test("the other vendors still resolve", () => {
    expect(vendorLabelKey("claude-opus-4-1", "Claude Opus 4.1")).toBe("model.provider.anthropic")
    expect(vendorLabelKey("gemini-2.5-pro", "Gemini 2.5 Pro")).toBe("model.provider.google")
    expect(vendorLabelKey("grok-4", "Grok 4")).toBe("model.provider.xai")
    expect(vendorLabelKey("meta-llama/Llama-3.3-70B", "Llama 3.3 70B")).toBe("model.provider.meta")
    expect(vendorLabelKey("palm-2", "PaLM 2")).toBe("model.provider.google")
  })

  test("a claude served through another provider still reads Anthropic — the reason to keep the guess", () => {
    expect(vendorLabelKey("anthropic/claude-sonnet-5", "Claude Sonnet 5")).toBe("model.provider.anthropic")
  })
})

describe("vendorLabelKey — the collision class, not just the one bug", () => {
  test("a short needle inside a longer word claims nothing", () => {
    expect(vendorLabelKey("metamath-7b", "MetaMath 7B")).toBeUndefined()
    expect(vendorLabelKey("palmyra-x5", "Palmyra X5")).toBeUndefined()
    expect(vendorLabelKey("bardic-7b", "Bardic 7B")).toBeUndefined()
    expect(vendorLabelKey("solo1-preview", "Solo1 Preview")).toBeUndefined()
    expect(vendorLabelKey("proto4-mini", "Proto4 Mini")).toBeUndefined()
  })

  test("our own configured models resolve honestly", () => {
    for (const id of [
      "Qwen3.6-35B-A3B-GGUF:UD-Q4_K_XL",
      "Qwen3-Coder-30B-A3B-Instruct",
      "GLM-4.5-Air-GGUF:UD-Q4_K_XL",
      "DeepSeek V4 Flash q2",
      "devstral:latest",
    ]) {
      expect(vendorLabelKey(id, id)).toBeUndefined()
    }
  })

  test("gemma is Google's, and we do NOT claim it — a miss is not a false positive", () => {
    expect(vendorLabelKey("gemma-4-31B-it", "gemma-4-31B-it")).toBeUndefined()
  })
})
