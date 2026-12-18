import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261208121954_genome",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`train_plan\` ADD \`genome_file\` text;`)
      yield* tx.run(`ALTER TABLE \`train_plan\` ADD \`genome_hash\` text;`)
      yield* tx.run(`ALTER TABLE \`train_run\` ADD \`epoch\` text;`)
      yield* tx.run(`UPDATE \`train_plan\` SET \`genome_file\` = \`dataset_file\`, \`genome_hash\` = \`dataset_hash\`;`)
      yield* tx.run(`UPDATE \`train_run\` SET \`epoch\` = \`dataset\`;`)
      yield* tx.run(
        `UPDATE \`train_pipeline\` SET \`definition\` = REPLACE(REPLACE(\`definition\`, '#<DATASET_NAME>', '#<EPOCH_FILE_NAME>'), '#<DATASET>', '#<EPOCH_FILE>');`,
      )
      yield* tx.run(`ALTER TABLE \`train_plan\` DROP COLUMN \`persona_file\`;`)
      yield* tx.run(`ALTER TABLE \`train_plan\` DROP COLUMN \`persona_at\`;`)
      yield* tx.run(`ALTER TABLE \`train_plan\` DROP COLUMN \`dataset_file\`;`)
      yield* tx.run(`ALTER TABLE \`train_plan\` DROP COLUMN \`dataset_hash\`;`)
      yield* tx.run(`ALTER TABLE \`train_run\` DROP COLUMN \`dataset\`;`)
    })
  },
} satisfies DatabaseMigration.Migration
