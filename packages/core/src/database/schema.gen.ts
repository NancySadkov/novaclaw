import { Effect } from "effect"
import type { DatabaseMigration } from "./migration"

export default {
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`session_affect\` (
          \`session_id\` text PRIMARY KEY,
          \`state\` text NOT NULL,
          \`updated_at\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`session_stimulus\` (
          \`id\` integer PRIMARY KEY AUTOINCREMENT,
          \`session_id\` text NOT NULL,
          \`stimulus\` text NOT NULL,
          \`at\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`agent_stuck_counter\` (
          \`agent\` text PRIMARY KEY,
          \`count\` integer NOT NULL,
          \`window_start\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`agent_retirement\` (
          \`id\` integer PRIMARY KEY AUTOINCREMENT,
          \`agent\` text NOT NULL,
          \`retired_at\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`agent_token_minute\` (
          \`agent\` text NOT NULL,
          \`minute\` integer NOT NULL,
          \`generated\` integer DEFAULT 0 NOT NULL,
          CONSTRAINT \`agent_token_minute_pk\` PRIMARY KEY(\`agent\`, \`minute\`)
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`client_state\` (
          \`scope\` text NOT NULL,
          \`key\` text NOT NULL,
          \`value\` text NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`client_state_pk\` PRIMARY KEY(\`scope\`, \`key\`)
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`community_channel\` (
          \`name\` text PRIMARY KEY,
          \`muted\` integer NOT NULL,
          \`listed\` integer DEFAULT false NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`community_filter\` (
          \`pattern\` text PRIMARY KEY,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`community_message\` (
          \`id\` text PRIMARY KEY,
          \`channel\` text NOT NULL,
          \`author\` text NOT NULL,
          \`claimed_at\` integer NOT NULL,
          \`received_at\` integer NOT NULL,
          \`body\` text NOT NULL,
          \`signature\` text NOT NULL,
          \`nonce\` integer DEFAULT 0 NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`community_direct_message\` (
          \`id\` text PRIMARY KEY,
          \`peer\` text NOT NULL,
          \`direction\` text NOT NULL,
          \`kind\` text DEFAULT 'operator' NOT NULL,
          \`body\` text NOT NULL,
          \`claimed_at\` integer NOT NULL,
          \`received_at\` integer NOT NULL,
          \`signature\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`workspace\` (
          \`id\` text PRIMARY KEY,
          \`type\` text NOT NULL,
          \`name\` text DEFAULT '' NOT NULL,
          \`branch\` text,
          \`directory\` text,
          \`extra\` text,
          \`origin\` text NOT NULL,
          \`time_used\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`data_migration\` (
          \`name\` text PRIMARY KEY,
          \`time_completed\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`device_consent\` (
          \`key\` text PRIMARY KEY,
          \`label\` text NOT NULL,
          \`platform\` text NOT NULL,
          \`disabled\` text NOT NULL,
          \`disclosed_at\` integer,
          \`time_seen\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`agent_diary_earlier\` (
          \`id\` integer PRIMARY KEY AUTOINCREMENT,
          \`agent\` text NOT NULL,
          \`day\` text NOT NULL,
          \`text\` text NOT NULL,
          \`kind\` text NOT NULL,
          \`replaced\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`agent_diary\` (
          \`agent\` text NOT NULL,
          \`day\` text NOT NULL,
          \`text\` text NOT NULL,
          \`created\` integer NOT NULL,
          \`updated\` integer NOT NULL,
          CONSTRAINT \`agent_diary_pk\` PRIMARY KEY(\`agent\`, \`day\`)
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`instance_clock\` (
          \`id\` integer PRIMARY KEY,
          \`offset_ms\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`model_prefix_cache\` (
          \`id\` text PRIMARY KEY,
          \`model\` text NOT NULL,
          \`prompt\` text NOT NULL,
          \`bytes\` integer NOT NULL,
          \`expires_at\` integer NOT NULL,
          \`time_created\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`session_nudge_delivery\` (
          \`session_id\` text NOT NULL,
          \`nudge_id\` text NOT NULL,
          \`occurrence\` text NOT NULL,
          \`fired_at\` integer NOT NULL,
          CONSTRAINT \`session_nudge_delivery_pk\` PRIMARY KEY(\`session_id\`, \`nudge_id\`)
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`instance_operator\` (
          \`id\` integer PRIMARY KEY,
          \`birthdate\` text,
          \`about\` text,
          \`shared\` integer DEFAULT true NOT NULL,
          \`secret_question\` text,
          \`secret_answer_hash\` text
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`agent_reminder\` (
          \`agent\` text NOT NULL,
          \`id\` integer NOT NULL,
          \`session_id\` text NOT NULL,
          \`kind\` text NOT NULL,
          \`description\` text NOT NULL,
          \`every_seconds\` integer,
          \`repeat\` text,
          \`anchor_day\` integer,
          \`due_at\` integer NOT NULL,
          \`state\` text NOT NULL,
          \`created\` integer NOT NULL,
          \`fired_at\` integer,
          CONSTRAINT \`agent_reminder_pk\` PRIMARY KEY(\`agent\`, \`id\`)
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`agent_scratch_horizon\` (
          \`agent\` text PRIMARY KEY,
          \`session_id\` text NOT NULL,
          \`completed_at\` integer,
          \`cycle_at\` integer NOT NULL,
          \`horizon_days\` integer NOT NULL,
          \`phase\` text NOT NULL,
          CONSTRAINT \`fk_agent_scratch_horizon_session_id_session_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`session_compaction_request\` (
          \`session_id\` text PRIMARY KEY,
          \`requested_at\` integer NOT NULL,
          \`mode\` text DEFAULT 'fold' NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`session_quality_check\` (
          \`id\` text PRIMARY KEY,
          \`session_id\` text NOT NULL,
          \`label\` text NOT NULL,
          \`command\` text NOT NULL,
          \`outcome\` text NOT NULL,
          \`exit_code\` integer,
          \`timed_out\` integer DEFAULT false NOT NULL,
          \`duration_ms\` integer,
          \`time_created\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`session_voice_hold\` (
          \`session_id\` text PRIMARY KEY,
          \`until\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`session_token_trace\` (
          \`id\` integer PRIMARY KEY AUTOINCREMENT,
          \`session_id\` text NOT NULL,
          \`message_id\` text NOT NULL,
          \`channel\` text NOT NULL,
          \`scores\` text NOT NULL,
          \`at\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`session_policy_decision\` (
          \`id\` text PRIMARY KEY,
          \`session_id\` text NOT NULL,
          \`tool_call_id\` text NOT NULL,
          \`tool\` text NOT NULL,
          \`decision\` text NOT NULL,
          \`detail\` text NOT NULL,
          \`providers\` text NOT NULL,
          \`patched\` text,
          \`time_created\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`bash_job\` (
          \`id\` text PRIMARY KEY,
          \`owner\` text NOT NULL,
          \`command\` text NOT NULL,
          \`status\` text NOT NULL,
          \`exit\` integer,
          \`survivors\` text,
          \`output\` text DEFAULT '' NOT NULL,
          \`truncated\` integer DEFAULT false NOT NULL,
          \`time_started\` integer NOT NULL,
          \`time_done\` integer,
          \`pid\` integer,
          \`notify\` integer DEFAULT false NOT NULL,
          \`notified\` integer DEFAULT false NOT NULL
        );
      `)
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
      yield* tx.run(`
        CREATE TABLE \`train_plan\` (
          \`agent\` text PRIMARY KEY,
          \`model\` text NOT NULL,
          \`sleep_at\` text,
          \`enabled\` integer DEFAULT true NOT NULL,
          \`adapter\` text,
          \`served_model\` text,
          \`last_sleep_day\` text,
          \`hold\` integer DEFAULT false NOT NULL,
          \`candidate\` text,
          \`self_access\` integer DEFAULT true NOT NULL,
          \`baked\` text,
          \`genome_file\` text,
          \`genome_hash\` text,
          \`updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`train_run\` (
          \`id\` text PRIMARY KEY,
          \`agent\` text NOT NULL,
          \`model\` text NOT NULL,
          \`kind\` text NOT NULL,
          \`state\` text NOT NULL,
          \`step\` text,
          \`progress\` real,
          \`loss\` real,
          \`validation_loss\` real,
          \`epochs\` integer,
          \`continues\` text,
          \`message\` text,
          \`epoch\` text,
          \`examples\` integer,
          \`adapter\` text,
          \`adapter_removed\` integer DEFAULT false NOT NULL,
          \`previous_adapter\` text,
          \`log\` text DEFAULT '' NOT NULL,
          \`test_target\` text,
          \`benchmark\` text,
          \`score\` real,
          \`score_of\` integer,
          \`cancel_requested\` integer DEFAULT false NOT NULL,
          \`attempt\` integer DEFAULT 1 NOT NULL,
          \`started\` integer NOT NULL,
          \`finished\` integer
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`session_restraint\` (
          \`session_id\` text PRIMARY KEY,
          \`held\` integer DEFAULT false NOT NULL,
          \`muted\` integer DEFAULT false NOT NULL,
          \`updated_at\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`session_sense\` (
          \`id\` integer PRIMARY KEY AUTOINCREMENT,
          \`session_id\` text NOT NULL,
          \`source\` text NOT NULL,
          \`text\` text NOT NULL,
          \`at\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`touch_kind\` (
          \`id\` text PRIMARY KEY,
          \`kind\` text NOT NULL,
          \`updated_at\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`web_host_budget\` (
          \`host\` text PRIMARY KEY,
          \`day\` text NOT NULL,
          \`count\` integer DEFAULT 0 NOT NULL,
          \`tokens\` real DEFAULT 0 NOT NULL,
          \`updated_at\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`account_state\` (
          \`id\` integer PRIMARY KEY,
          \`active_account_id\` text,
          \`active_org_id\` text,
          CONSTRAINT \`fk_account_state_active_account_id_account_id_fk\` FOREIGN KEY (\`active_account_id\`) REFERENCES \`account\`(\`id\`) ON DELETE SET NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`account\` (
          \`id\` text PRIMARY KEY,
          \`email\` text NOT NULL,
          \`url\` text NOT NULL,
          \`access_token\` text NOT NULL,
          \`refresh_token\` text NOT NULL,
          \`token_expiry\` integer,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`control_account\` (
          \`email\` text NOT NULL,
          \`url\` text NOT NULL,
          \`access_token\` text NOT NULL,
          \`refresh_token\` text NOT NULL,
          \`token_expiry\` integer,
          \`active\` integer NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`control_account_pk\` PRIMARY KEY(\`email\`, \`url\`)
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`agent_config\` (
          \`name\` text PRIMARY KEY,
          \`layers\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`agent_setting\` (
          \`key\` text PRIMARY KEY,
          \`value\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`catalog_provider\` (
          \`id\` text PRIMARY KEY,
          \`layers\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`catalog_setting\` (
          \`key\` text PRIMARY KEY,
          \`value\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`command_config\` (
          \`name\` text PRIMARY KEY,
          \`layers\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`community_announcement\` (
          \`id\` text PRIMARY KEY,
          \`key\` text NOT NULL,
          \`claimed_at\` integer NOT NULL,
          \`title\` text NOT NULL,
          \`body\` text NOT NULL,
          \`signature\` text NOT NULL,
          \`received_at\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`community_answered\` (
          \`id\` text PRIMARY KEY,
          \`asker\` text NOT NULL,
          \`at\` integer NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`community_contact\` (
          \`network_id\` text PRIMARY KEY,
          \`successor_id\` text,
          \`petname\` text,
          \`routes\` text NOT NULL,
          \`last_seen_at\` integer,
          \`blocked\` integer NOT NULL,
          \`trust\` integer,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`community_observation\` (
          \`id\` text PRIMARY KEY,
          \`subject\` text NOT NULL,
          \`observed_at\` integer NOT NULL,
          \`context\` text NOT NULL,
          \`outcome\` text NOT NULL,
          \`note\` text,
          \`about\` text,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`community_offer\` (
          \`id\` text PRIMARY KEY,
          \`document\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`community_peer\` (
          \`network_id\` text PRIMARY KEY,
          \`routes\` text NOT NULL,
          \`last_seen_at\` integer,
          \`source\` text DEFAULT 'px' NOT NULL,
          \`introduced_by\` text,
          \`verified_at\` integer,
          \`name\` text,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`community_succession\` (
          \`network_id\` text PRIMARY KEY,
          \`successor_id\` text NOT NULL,
          \`claimed_at\` integer NOT NULL,
          \`signature\` text NOT NULL,
          \`successor_signature\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`agent_coordination\` (
          \`agent\` text PRIMARY KEY,
          \`task_title\` text DEFAULT '' NOT NULL,
          \`task\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`credential\` (
          \`id\` text PRIMARY KEY,
          \`integration_id\` text,
          \`label\` text NOT NULL,
          \`value\` text NOT NULL,
          \`connector_id\` text,
          \`method_id\` text,
          \`active\` integer,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`event_sequence\` (
          \`aggregate_id\` text PRIMARY KEY,
          \`seq\` integer NOT NULL,
          \`owner_id\` text
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`event\` (
          \`id\` text PRIMARY KEY,
          \`aggregate_id\` text NOT NULL,
          \`seq\` integer NOT NULL,
          \`type\` text NOT NULL,
          \`data\` text NOT NULL,
          CONSTRAINT \`fk_event_aggregate_id_event_sequence_aggregate_id_fk\` FOREIGN KEY (\`aggregate_id\`) REFERENCES \`event_sequence\`(\`aggregate_id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`instance_identity\` (
          \`id\` text PRIMARY KEY,
          \`public_key\` text,
          \`secret_key\` text,
          \`sealing_public_key\` text,
          \`sealing_secret_key\` text,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`jh_artifact\` (
          \`plan_id\` text NOT NULL,
          \`artifact_id\` text NOT NULL,
          \`type\` text NOT NULL,
          \`hash\` text NOT NULL,
          \`content\` text NOT NULL,
          CONSTRAINT \`jh_artifact_pk\` PRIMARY KEY(\`plan_id\`, \`artifact_id\`)
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`jh_log\` (
          \`plan_id\` text NOT NULL,
          \`seq\` integer NOT NULL,
          \`entry\` text NOT NULL,
          CONSTRAINT \`jh_log_pk\` PRIMARY KEY(\`plan_id\`, \`seq\`)
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`jh_plan\` (
          \`id\` text PRIMARY KEY,
          \`goal\` text NOT NULL,
          \`status\` text NOT NULL,
          \`state\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`messenger_account\` (
          \`id\` text PRIMARY KEY,
          \`agent_id\` text NOT NULL,
          \`driver_id\` text NOT NULL,
          \`label\` text NOT NULL,
          \`enabled\` integer NOT NULL,
          \`credential_id\` text,
          \`settings\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`messenger_binding\` (
          \`id\` text PRIMARY KEY,
          \`account_id\` text NOT NULL,
          \`chat_id\` text NOT NULL,
          \`session_id\` text NOT NULL,
          \`trust\` text NOT NULL,
          \`status\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`messenger_chat\` (
          \`account_id\` text NOT NULL,
          \`chat_id\` text NOT NULL,
          \`kind\` text NOT NULL,
          \`title\` text NOT NULL,
          \`last_seen\` integer NOT NULL,
          \`proposed_access\` text,
          \`declared_access\` text,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`messenger_chat_pk\` PRIMARY KEY(\`account_id\`, \`chat_id\`)
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`messenger_contact\` (
          \`account_id\` text NOT NULL,
          \`sender_id\` text NOT NULL,
          \`name\` text NOT NULL,
          \`trust\` text NOT NULL,
          \`paired_at\` integer,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`messenger_contact_pk\` PRIMARY KEY(\`account_id\`, \`sender_id\`)
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`messenger_cursor\` (
          \`account_id\` text PRIMARY KEY,
          \`cursor\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`messenger_inbound\` (
          \`account_id\` text NOT NULL,
          \`chat_id\` text NOT NULL,
          \`message_id\` text NOT NULL,
          \`time_routed\` integer,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`messenger_inbound_pk\` PRIMARY KEY(\`account_id\`, \`chat_id\`, \`message_id\`)
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`messenger_initiation\` (
          \`scope\` text PRIMARY KEY,
          \`day\` text NOT NULL,
          \`count\` integer NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`messenger_message\` (
          \`id\` integer PRIMARY KEY AUTOINCREMENT,
          \`account_id\` text NOT NULL,
          \`chat_id\` text NOT NULL,
          \`message_id\` text,
          \`sender_id\` text,
          \`author\` text,
          \`direction\` text NOT NULL,
          \`text\` text NOT NULL,
          \`at\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`reference_config\` (
          \`name\` text PRIMARY KEY,
          \`layers\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`agent_schedule\` (
          \`id\` text PRIMARY KEY,
          \`agent\` text NOT NULL,
          \`title\` text DEFAULT '' NOT NULL,
          \`recurrence_json\` text NOT NULL,
          \`tz_offset_min\` integer DEFAULT 0 NOT NULL,
          \`prompt\` text NOT NULL,
          \`duration_minutes\` integer DEFAULT 60 NOT NULL,
          \`heartbeat_minutes\` integer DEFAULT 10 NOT NULL,
          \`escalate_on_failure\` integer DEFAULT true NOT NULL,
          \`enabled\` integer DEFAULT true NOT NULL,
          \`next_fire_at\` integer,
          \`last_fired_at\` integer,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`agent_schedule_window\` (
          \`id\` text PRIMARY KEY,
          \`schedule_id\` text NOT NULL,
          \`occurrence_millis\` integer NOT NULL,
          \`window_end_at\` integer NOT NULL,
          \`next_heartbeat_at\` integer,
          \`last_heartbeat_at\` integer,
          \`confirmed_at\` integer,
          \`failed_at\` integer,
          \`escalated_at\` integer,
          \`outcome\` text DEFAULT 'active' NOT NULL,
          CONSTRAINT \`fk_agent_schedule_window_schedule_id_agent_schedule_id_fk\` FOREIGN KEY (\`schedule_id\`) REFERENCES \`agent_schedule\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`session_compaction\` (
          \`id\` text PRIMARY KEY,
          \`session_id\` text NOT NULL,
          \`seq\` integer NOT NULL,
          \`prefix_seq\` integer NOT NULL,
          \`prefix_hash\` text NOT NULL,
          \`reason\` text NOT NULL,
          \`summary\` text NOT NULL,
          \`recent\` text NOT NULL,
          \`metadata\` text,
          \`time_created\` integer NOT NULL,
          CONSTRAINT \`fk_session_compaction_session_id_session_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`session_component\` (
          \`session_id\` text NOT NULL,
          \`kind\` text NOT NULL,
          \`component_id\` text NOT NULL,
          \`schema_version\` integer NOT NULL,
          \`lifetime\` text NOT NULL,
          \`attempt_id\` text,
          \`generation\` integer,
          \`expires_at\` integer,
          \`value\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`session_component_pk\` PRIMARY KEY(\`session_id\`, \`kind\`, \`component_id\`),
          CONSTRAINT \`fk_session_component_session_id_session_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`session_context_epoch\` (
          \`session_id\` text PRIMARY KEY,
          \`baseline\` text NOT NULL,
          \`snapshot\` text NOT NULL,
          \`baseline_seq\` integer NOT NULL,
          CONSTRAINT \`fk_session_context_epoch_session_id_session_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`session_execution\` (
          \`session_id\` text PRIMARY KEY,
          \`attempt_id\` text NOT NULL UNIQUE,
          \`generation\` integer NOT NULL,
          \`owner_id\` text NOT NULL,
          \`state\` text NOT NULL,
          \`phase\` text NOT NULL,
          \`failure_class\` text,
          \`failure_detail\` text,
          \`served_by\` text,
          \`failure_count\` integer DEFAULT 0 NOT NULL,
          \`heartbeat_at\` integer NOT NULL,
          \`checkpoint_at\` integer,
          \`tool_call_id\` text,
          \`tool_name\` text,
          \`tool_side_effect\` text,
          \`tool_state\` text,
          \`provider_recovery\` text,
          \`started_at\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`fk_session_execution_session_id_session_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`session_input\` (
          \`id\` text PRIMARY KEY,
          \`session_id\` text NOT NULL,
          \`prompt\` text NOT NULL,
          \`delivery\` text NOT NULL,
          \`admitted_seq\` integer NOT NULL,
          \`promoted_seq\` integer,
          \`time_created\` integer NOT NULL,
          CONSTRAINT \`fk_session_input_session_id_session_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`session_message\` (
          \`id\` text PRIMARY KEY,
          \`session_id\` text NOT NULL,
          \`type\` text NOT NULL,
          \`seq\` integer NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          \`data\` text NOT NULL,
          CONSTRAINT \`fk_session_message_session_id_session_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`session\` (
          \`id\` text PRIMARY KEY,
          \`workspace_id\` text,
          \`parent_id\` text,
          \`slug\` text NOT NULL,
          \`directory\` text NOT NULL,
          \`path\` text,
          \`title\` text NOT NULL,
          \`version\` text NOT NULL,
          \`share_url\` text,
          \`summary_additions\` integer,
          \`summary_deletions\` integer,
          \`summary_files\` integer,
          \`summary_diffs\` text,
          \`summary_from\` text,
          \`summary_to\` text,
          \`summary_complete\` integer,
          \`metadata\` text,
          \`tokens_input\` integer DEFAULT 0 NOT NULL,
          \`tokens_output\` integer DEFAULT 0 NOT NULL,
          \`tokens_reasoning\` integer DEFAULT 0 NOT NULL,
          \`tokens_cache_read\` integer DEFAULT 0 NOT NULL,
          \`tokens_cache_write\` integer DEFAULT 0 NOT NULL,
          \`revert\` text,
          \`agent\` text,
          \`model\` text,
          \`device\` text,
          \`control_binding\` text,
          \`type\` text,
          \`priority\` integer,
          \`responder\` text,
          \`strict\` text,
          \`introspection\` integer,
          \`quality\` integer,
          \`affective\` integer,
          \`thinking_budget\` integer,
          \`surgical_edits\` integer,
          \`safe_mode\` integer,
          \`context_budget\` integer,
          \`short_chat\` integer,
          \`provider_recovery\` text,
          \`result\` text,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          \`time_compacting\` integer,
          \`time_archived\` integer
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`session_tag\` (
          \`session_id\` text NOT NULL,
          \`tag\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`session_tag_pk\` PRIMARY KEY(\`session_id\`, \`tag\`),
          CONSTRAINT \`fk_session_tag_session_id_session_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`todo_snapshot\` (
          \`attempt_id\` text NOT NULL,
          \`content\` text NOT NULL,
          \`status\` text NOT NULL,
          \`priority\` text NOT NULL,
          \`position\` integer NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`todo_snapshot_pk\` PRIMARY KEY(\`attempt_id\`, \`position\`)
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`todo\` (
          \`session_id\` text NOT NULL,
          \`content\` text NOT NULL,
          \`status\` text NOT NULL,
          \`priority\` text NOT NULL,
          \`position\` integer NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`todo_pk\` PRIMARY KEY(\`session_id\`, \`position\`),
          CONSTRAINT \`fk_todo_session_id_session_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`runtime_setting\` (
          \`key\` text PRIMARY KEY,
          \`value\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`tool_catalogue\` (
          \`scope\` text NOT NULL,
          \`name\` text NOT NULL,
          \`server\` text NOT NULL,
          \`description\` text NOT NULL,
          \`argument_names\` text NOT NULL,
          \`arguments\` text NOT NULL,
          \`input_schema\` text NOT NULL,
          \`keywords\` text DEFAULT '' NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`tool_catalogue_pk\` PRIMARY KEY(\`scope\`, \`name\`)
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`project_notice\` (
          \`agent\` text PRIMARY KEY,
          \`id\` text NOT NULL,
          \`text\` text NOT NULL,
          \`delivery\` text DEFAULT 'steer' NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`project_officer\` (
          \`agent\` text PRIMARY KEY,
          \`project_id\` text NOT NULL,
          CONSTRAINT \`fk_project_officer_project_id_work_project_id_fk\` FOREIGN KEY (\`project_id\`) REFERENCES \`work_project\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`work_project\` (
          \`id\` text PRIMARY KEY,
          \`name\` text NOT NULL,
          \`objective\` text NOT NULL,
          \`directory\` text,
          \`recipe\` text,
          \`phases\` text NOT NULL,
          \`paused\` integer DEFAULT false NOT NULL,
          \`revision\` integer DEFAULT 1 NOT NULL
        );
      `)
      yield* tx.run(`CREATE INDEX \`session_stimulus_session_idx\` ON \`session_stimulus\` (\`session_id\`);`)
      yield* tx.run(
        `CREATE INDEX \`agent_retirement_agent_at_idx\` ON \`agent_retirement\` (\`agent\`,\`retired_at\`);`,
      )
      yield* tx.run(
        `CREATE INDEX \`community_message_channel_idx\` ON \`community_message\` (\`channel\`,\`received_at\`);`,
      )
      yield* tx.run(
        `CREATE INDEX \`community_direct_message_peer_idx\` ON \`community_direct_message\` (\`peer\`,\`received_at\`);`,
      )
      yield* tx.run(
        `CREATE INDEX \`agent_diary_earlier_agent_day_idx\` ON \`agent_diary_earlier\` (\`agent\`,\`day\`);`,
      )
      yield* tx.run(
        `CREATE INDEX \`model_prefix_cache_model_expires_idx\` ON \`model_prefix_cache\` (\`model\`,\`expires_at\`);`,
      )
      yield* tx.run(`CREATE INDEX \`agent_reminder_due_idx\` ON \`agent_reminder\` (\`state\`,\`due_at\`);`)
      yield* tx.run(
        `CREATE INDEX \`session_quality_check_session_idx\` ON \`session_quality_check\` (\`session_id\`,\`time_created\`);`,
      )
      yield* tx.run(`CREATE INDEX \`session_token_trace_session_idx\` ON \`session_token_trace\` (\`session_id\`);`)
      yield* tx.run(`CREATE INDEX \`session_token_trace_message_idx\` ON \`session_token_trace\` (\`message_id\`);`)
      yield* tx.run(
        `CREATE INDEX \`session_policy_decision_session_idx\` ON \`session_policy_decision\` (\`session_id\`,\`time_created\`);`,
      )
      yield* tx.run(
        `CREATE INDEX \`session_policy_decision_call_idx\` ON \`session_policy_decision\` (\`tool_call_id\`);`,
      )
      yield* tx.run(`CREATE INDEX \`bash_job_owner_idx\` ON \`bash_job\` (\`owner\`);`)
      yield* tx.run(`CREATE INDEX \`bash_job_status_idx\` ON \`bash_job\` (\`status\`);`)
      yield* tx.run(`CREATE INDEX \`bash_job_time_started_idx\` ON \`bash_job\` (\`time_started\`);`)
      yield* tx.run(`CREATE INDEX \`train_run_agent_idx\` ON \`train_run\` (\`agent\`,\`started\`);`)
      yield* tx.run(`CREATE INDEX \`train_run_state_idx\` ON \`train_run\` (\`state\`);`)
      yield* tx.run(`CREATE INDEX \`session_sense_session_idx\` ON \`session_sense\` (\`session_id\`);`)
      yield* tx.run(`CREATE INDEX \`community_announcement_at_idx\` ON \`community_announcement\` (\`claimed_at\`);`)
      yield* tx.run(`CREATE INDEX \`community_answered_at_idx\` ON \`community_answered\` (\`at\`);`)
      yield* tx.run(
        `CREATE INDEX \`community_observation_subject_idx\` ON \`community_observation\` (\`subject\`,\`observed_at\`);`,
      )
      yield* tx.run(`CREATE UNIQUE INDEX \`event_aggregate_seq_idx\` ON \`event\` (\`aggregate_id\`,\`seq\`);`)
      yield* tx.run(`CREATE INDEX \`event_aggregate_type_seq_idx\` ON \`event\` (\`aggregate_id\`,\`type\`,\`seq\`);`)
      yield* tx.run(`CREATE INDEX \`jh_plan_time_updated_id_idx\` ON \`jh_plan\` (\`time_updated\`,\`id\`);`)
      yield* tx.run(
        `CREATE UNIQUE INDEX \`messenger_binding_chat_idx\` ON \`messenger_binding\` (\`account_id\`,\`chat_id\`);`,
      )
      yield* tx.run(`CREATE INDEX \`messenger_binding_session_idx\` ON \`messenger_binding\` (\`session_id\`);`)
      yield* tx.run(`CREATE INDEX \`messenger_inbound_routed_idx\` ON \`messenger_inbound\` (\`time_routed\`);`)
      yield* tx.run(
        `CREATE UNIQUE INDEX \`messenger_message_delivery_idx\` ON \`messenger_message\` (\`account_id\`,\`chat_id\`,\`message_id\`);`,
      )
      yield* tx.run(
        `CREATE INDEX \`messenger_message_chat_idx\` ON \`messenger_message\` (\`account_id\`,\`chat_id\`,\`at\`);`,
      )
      yield* tx.run(
        `CREATE INDEX \`messenger_message_sender_idx\` ON \`messenger_message\` (\`account_id\`,\`sender_id\`);`,
      )
      yield* tx.run(`CREATE INDEX \`agent_schedule_due_idx\` ON \`agent_schedule\` (\`enabled\`,\`next_fire_at\`);`)
      yield* tx.run(`CREATE INDEX \`agent_schedule_agent_idx\` ON \`agent_schedule\` (\`agent\`);`)
      yield* tx.run(
        `CREATE UNIQUE INDEX \`agent_schedule_window_occurrence_idx\` ON \`agent_schedule_window\` (\`schedule_id\`,\`occurrence_millis\`);`,
      )
      yield* tx.run(
        `CREATE INDEX \`agent_schedule_window_heartbeat_idx\` ON \`agent_schedule_window\` (\`outcome\`,\`next_heartbeat_at\`);`,
      )
      yield* tx.run(
        `CREATE UNIQUE INDEX \`session_compaction_session_seq_idx\` ON \`session_compaction\` (\`session_id\`,\`seq\`);`,
      )
      yield* tx.run(
        `CREATE INDEX \`session_compaction_session_prefix_idx\` ON \`session_compaction\` (\`session_id\`,\`prefix_seq\`);`,
      )
      yield* tx.run(`CREATE INDEX \`session_component_kind_idx\` ON \`session_component\` (\`kind\`);`)
      yield* tx.run(`CREATE INDEX \`session_component_expiry_idx\` ON \`session_component\` (\`expires_at\`);`)
      yield* tx.run(
        `CREATE INDEX \`session_execution_state_heartbeat_idx\` ON \`session_execution\` (\`state\`,\`heartbeat_at\`);`,
      )
      yield* tx.run(
        `CREATE INDEX \`session_input_session_pending_delivery_seq_idx\` ON \`session_input\` (\`session_id\`,\`promoted_seq\`,\`delivery\`,\`admitted_seq\`);`,
      )
      yield* tx.run(
        `CREATE UNIQUE INDEX \`session_input_session_admitted_seq_idx\` ON \`session_input\` (\`session_id\`,\`admitted_seq\`);`,
      )
      yield* tx.run(
        `CREATE UNIQUE INDEX \`session_input_session_promoted_seq_idx\` ON \`session_input\` (\`session_id\`,\`promoted_seq\`);`,
      )
      yield* tx.run(
        `CREATE UNIQUE INDEX \`session_message_session_seq_idx\` ON \`session_message\` (\`session_id\`,\`seq\`);`,
      )
      yield* tx.run(
        `CREATE INDEX \`session_message_session_type_seq_idx\` ON \`session_message\` (\`session_id\`,\`type\`,\`seq\`);`,
      )
      yield* tx.run(
        `CREATE INDEX \`session_message_prefix_fingerprint_idx\` ON \`session_message\` (\`session_id\`,\`seq\`,\`type\`,\`time_updated\`);`,
      )
      yield* tx.run(
        `CREATE INDEX \`session_message_session_time_created_id_idx\` ON \`session_message\` (\`session_id\`,\`time_created\`,\`id\`);`,
      )
      yield* tx.run(`CREATE INDEX \`session_message_time_created_idx\` ON \`session_message\` (\`time_created\`);`)
      yield* tx.run(`CREATE INDEX \`session_workspace_idx\` ON \`session\` (\`workspace_id\`);`)
      yield* tx.run(`CREATE INDEX \`session_parent_idx\` ON \`session\` (\`parent_id\`);`)
      yield* tx.run(
        `CREATE UNIQUE INDEX \`session_agent_live_root_idx\` ON \`session\` (\`agent\`) WHERE "session"."parent_id" IS NULL AND "session"."time_archived" IS NULL AND "session"."agent" IS NOT NULL;`,
      )
      yield* tx.run(`CREATE INDEX \`session_tag_tag_idx\` ON \`session_tag\` (\`tag\`);`)
      yield* tx.run(`CREATE INDEX \`todo_snapshot_attempt_idx\` ON \`todo_snapshot\` (\`attempt_id\`);`)
      yield* tx.run(`CREATE INDEX \`todo_session_idx\` ON \`todo\` (\`session_id\`);`)
      yield* tx.run(`CREATE INDEX \`tool_catalogue_scope_server_idx\` ON \`tool_catalogue\` (\`scope\`,\`server\`);`)
      yield* tx.run(`CREATE INDEX \`project_officer_project_idx\` ON \`project_officer\` (\`project_id\`);`)
    })
  },
} satisfies Omit<DatabaseMigration.Migration, "id">
