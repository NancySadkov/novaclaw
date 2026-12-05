import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261127104215_train_pipeline_add",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`train_pipeline\` (
          \`model\` text PRIMARY KEY,
          \`definition\` text NOT NULL,
          \`updated\` integer NOT NULL,
          \`checked\` integer,
          \`alive\` integer,
          \`check_detail\` text
        );
      `)
      yield* tx.run(`ALTER TABLE \`train_plan\` ADD \`model\` text DEFAULT '' NOT NULL;`)
      yield* tx.run(`ALTER TABLE \`train_run\` ADD \`model\` text DEFAULT '' NOT NULL;`)
      const modelOfRig = `COALESCE(NULLIF(json_extract(\`definition\`, '$.values.WRITER_MODEL'), ''), \`name\`)`
      yield* tx.run(
        `INSERT INTO \`train_pipeline\`(\`model\`, \`definition\`, \`updated\`) SELECT ${modelOfRig}, \`definition\`, \`updated\` FROM \`train_rig\` WHERE true ON CONFLICT DO NOTHING;`,
      )
      yield* tx.run(
        `UPDATE \`train_plan\` SET \`model\` = COALESCE((SELECT ${modelOfRig} FROM \`train_rig\` WHERE \`train_rig\`.\`name\` = \`train_plan\`.\`rig\`), \`rig\`);`,
      )
      yield* tx.run(
        `UPDATE \`train_run\` SET \`model\` = COALESCE((SELECT ${modelOfRig} FROM \`train_rig\` WHERE \`train_rig\`.\`name\` = \`train_run\`.\`rig\`), \`rig\`);`,
      )
    })
  },
} satisfies DatabaseMigration.Migration
