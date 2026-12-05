/// <reference path="../text-assets.d.ts" />
import qwenCheck from "./pipelines/qwen3.8-27b-24gb/box/check.sh" with { type: "text" }
import qwenImage from "./pipelines/qwen3.8-27b-24gb/box/image.sh" with { type: "text" }
import qwenLoraDflashPatch from "./pipelines/qwen3.8-27b-24gb/box/lora_dflash_patch.py" with { type: "text" }
import qwenCommon from "./pipelines/qwen3.8-27b-24gb/box/common.sh" with { type: "text" }
import qwenBaseRecipe from "./pipelines/qwen3.8-27b-24gb/box/Qwen3.8-27B-Heretic-ARA-NVFP4-Base.yaml" with { type: "text" }
import qwenLoraRecipe from "./pipelines/qwen3.8-27b-24gb/box/Qwen3.8-27B-Heretic-ARA-NVFP4-LoRA.yaml" with { type: "text" }
import qwenAdapters from "./pipelines/qwen3.8-27b-24gb/box/adapters.sh" with { type: "text" }
import qwenAssign from "./pipelines/qwen3.8-27b-24gb/box/assign.sh" with { type: "text" }
import qwenPack from "./pipelines/qwen3.8-27b-24gb/box/pack.sh" with { type: "text" }
import qwenUnpack from "./pipelines/qwen3.8-27b-24gb/box/unpack.sh" with { type: "text" }
import qwenForget from "./pipelines/qwen3.8-27b-24gb/box/forget.sh" with { type: "text" }
import qwenRollback from "./pipelines/qwen3.8-27b-24gb/box/rollback.sh" with { type: "text" }
import qwenServe from "./pipelines/qwen3.8-27b-24gb/box/serve.sh" with { type: "text" }
import qwenServeAdapter from "./pipelines/qwen3.8-27b-24gb/box/serve_adapter.py" with { type: "text" }
import qwenSleep from "./pipelines/qwen3.8-27b-24gb/box/sleep.sh" with { type: "text" }
import qwenTest from "./pipelines/qwen3.8-27b-24gb/box/test.sh" with { type: "text" }
import qwenTrain from "./pipelines/qwen3.8-27b-24gb/box/train.sh" with { type: "text" }
import qwenTrainLora from "./pipelines/qwen3.8-27b-24gb/box/train_lora.py" with { type: "text" }
import qwenWake from "./pipelines/qwen3.8-27b-24gb/box/wake.sh" with { type: "text" }
import { definition as qwenPipeline } from "./pipelines/qwen3.8-27b-24gb/definition"

export interface Template {
  readonly id: string
  readonly title: string
  readonly definition: Record<string, unknown>
  readonly files: Readonly<Record<string, string>>
}

const { title: qwenTitle, ...qwenDefinition } = qwenPipeline

export const TEMPLATES: readonly Template[] = [
  {
    id: "qwen3.8-27b-24gb",
    title: qwenTitle,
    definition: qwenDefinition,
    files: {
      "check.sh": qwenCheck,
      "image.sh": qwenImage,
      "lora_dflash_patch.py": qwenLoraDflashPatch,
      "common.sh": qwenCommon,
      "adapters.sh": qwenAdapters,
      "assign.sh": qwenAssign,
      "forget.sh": qwenForget,
      "pack.sh": qwenPack,
      "unpack.sh": qwenUnpack,
      "rollback.sh": qwenRollback,
      "serve.sh": qwenServe,
      "sleep.sh": qwenSleep,
      "test.sh": qwenTest,
      "train.sh": qwenTrain,
      "wake.sh": qwenWake,
      "train_lora.py": qwenTrainLora,
      "serve_adapter.py": qwenServeAdapter,
      "Qwen3.8-27B-Heretic-ARA-NVFP4-Base.yaml": qwenBaseRecipe,
      "Qwen3.8-27B-Heretic-ARA-NVFP4-LoRA.yaml": qwenLoraRecipe,
    },
  },
]

export const template = (id: string | undefined): Template | undefined => TEMPLATES.find((item) => item.id === id)

export const valuesOf = (pipeline: { readonly template: string; readonly values: Readonly<Record<string, string>> }): Record<string, string> => ({
  ...((template(pipeline.template)?.definition["values"] as Record<string, string> | undefined) ?? {}),
  ...pipeline.values,
})
