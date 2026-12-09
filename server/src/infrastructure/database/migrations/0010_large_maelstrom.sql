CREATE TABLE `coordination_deliveries` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`delivery_key` text NOT NULL,
	`message_id` integer,
	`sender` text NOT NULL,
	`recipient` text NOT NULL,
	`recipient_session` text,
	`channel` text NOT NULL,
	`project` text,
	`task_id` integer,
	`task_title` text,
	`round` integer,
	`kind` text NOT NULL,
	`correlation_key` text,
	`correlation_state` text DEFAULT 'unmatched' NOT NULL,
	`correlation_confidence` text,
	`transport_state` text NOT NULL,
	`transport_confidence` text NOT NULL,
	`processing_state` text DEFAULT 'none' NOT NULL,
	`processing_confidence` text,
	`ack_state` text DEFAULT 'not_required' NOT NULL,
	`ack_confidence` text,
	`claimed_at` text,
	`claimed_by` text,
	`lease_expires_at` text,
	`last_attempt_at` text,
	`attempt_generation` integer DEFAULT 1 NOT NULL,
	`artifact_path` text,
	`artifact_version` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` text,
	`last_error` text,
	`dead_cause` text,
	`unknown_since` text,
	`accepted_at` text,
	`inbox_at` text,
	`processing_at` text,
	`processing_ended_at` text,
	`acked_at` text,
	`expires_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "chk_coord_channel" CHECK("coordination_deliveries"."channel" IN ('session','notice','archive')),
	CONSTRAINT "chk_coord_transport" CHECK("coordination_deliveries"."transport_state" IN ('created','sending','accepted','inbox','failed','outcome_unknown','expired','cancelled','superseded','dead')),
	CONSTRAINT "chk_coord_transport_confidence" CHECK("coordination_deliveries"."transport_confidence" IN ('observed','estimated','reported')),
	CONSTRAINT "chk_coord_processing" CHECK("coordination_deliveries"."processing_state" IN ('none','started','ended')),
	CONSTRAINT "chk_coord_processing_confidence" CHECK("coordination_deliveries"."processing_confidence" IS NULL OR "coordination_deliveries"."processing_confidence" IN ('observed','estimated','reported')),
	CONSTRAINT "chk_coord_ack" CHECK("coordination_deliveries"."ack_state" IN ('not_required','pending','acked','rejected')),
	CONSTRAINT "chk_coord_ack_confidence" CHECK("coordination_deliveries"."ack_confidence" IS NULL OR "coordination_deliveries"."ack_confidence" IN ('observed','estimated','reported')),
	CONSTRAINT "chk_coord_correlation_state" CHECK("coordination_deliveries"."correlation_state" IN ('unmatched','matched','ambiguous','matched_normalized')),
	CONSTRAINT "chk_coord_correlation_confidence" CHECK("coordination_deliveries"."correlation_confidence" IS NULL OR "coordination_deliveries"."correlation_confidence" IN ('observed','estimated','reported')),
	CONSTRAINT "chk_coord_kind" CHECK("coordination_deliveries"."kind" IN ('message','assignment','unblocked','approval_request','freeze','verdict_request','handoff','blocker','reminder','escalation','notice')),
	CONSTRAINT "chk_coord_dead_cause" CHECK((("coordination_deliveries"."transport_state" = 'dead' AND "coordination_deliveries"."dead_cause" IS NOT NULL AND "coordination_deliveries"."dead_cause" IN ('attempt_cap','human_no_evidence')) OR ("coordination_deliveries"."transport_state" <> 'dead' AND "coordination_deliveries"."dead_cause" IS NULL))),
	CONSTRAINT "chk_coord_unknown_since" CHECK((("coordination_deliveries"."transport_state" = 'outcome_unknown' AND "coordination_deliveries"."unknown_since" IS NOT NULL) OR ("coordination_deliveries"."transport_state" <> 'outcome_unknown' AND "coordination_deliveries"."unknown_since" IS NULL)))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `coordination_deliveries_delivery_key_unique` ON `coordination_deliveries` (`delivery_key`);--> statement-breakpoint
CREATE INDEX `idx_coord_transport_next` ON `coordination_deliveries` (`transport_state`,`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `idx_coord_transport_lease` ON `coordination_deliveries` (`transport_state`,`lease_expires_at`);--> statement-breakpoint
CREATE INDEX `idx_coord_session_state` ON `coordination_deliveries` (`recipient_session`,`transport_state`);--> statement-breakpoint
CREATE INDEX `idx_coord_task` ON `coordination_deliveries` (`task_id`);--> statement-breakpoint
CREATE INDEX `idx_coord_created` ON `coordination_deliveries` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_coord_ack_expires` ON `coordination_deliveries` (`ack_state`,`expires_at`);--> statement-breakpoint
CREATE INDEX `idx_coord_correlation` ON `coordination_deliveries` (`correlation_key`,`transport_state`);--> statement-breakpoint
CREATE INDEX `idx_coord_unknown` ON `coordination_deliveries` (`transport_state`,`unknown_since`);--> statement-breakpoint
CREATE TABLE `coordination_delivery_attempts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`delivery_id` integer NOT NULL,
	`generation` integer NOT NULL,
	`attempt_no` integer NOT NULL,
	`worker` text NOT NULL,
	`claimed_at` text NOT NULL,
	`lease_expires_at` text NOT NULL,
	`result` text NOT NULL,
	`error` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`delivery_id`) REFERENCES `coordination_deliveries`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_coord_attempt_result" CHECK("coordination_delivery_attempts"."result" IN ('sending','accepted','failed','outcome_unknown','stale'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_coord_attempt_unique` ON `coordination_delivery_attempts` (`delivery_id`,`generation`,`attempt_no`);--> statement-breakpoint
CREATE TABLE `coordination_delivery_resolutions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`delivery_id` integer NOT NULL,
	`kind` text NOT NULL,
	`actor` text NOT NULL,
	`actor_kind` text NOT NULL,
	`authorization` text NOT NULL,
	`evidence_source` text,
	`evidence_ref` text,
	`reason` text NOT NULL,
	`previous_state` text NOT NULL,
	`new_state` text NOT NULL,
	`generation` integer NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`delivery_id`) REFERENCES `coordination_deliveries`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_coord_resolution_kind" CHECK("coordination_delivery_resolutions"."kind" IN ('resolve','requeue')),
	CONSTRAINT "chk_coord_actor_kind" CHECK("coordination_delivery_resolutions"."actor_kind" IN ('human','coordinator','system')),
	CONSTRAINT "chk_coord_authorization" CHECK("coordination_delivery_resolutions"."authorization" IN ('human','automatic','coordinator')),
	CONSTRAINT "chk_coord_evidence" CHECK("coordination_delivery_resolutions"."evidence_source" IS NULL OR "coordination_delivery_resolutions"."evidence_source" IN ('inbox_event','session_row','port_refusal','human_investigation','no_evidence'))
);
--> statement-breakpoint
CREATE TABLE `coordination_escalations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`subject_kind` text NOT NULL,
	`subject_id` integer,
	`reason` text NOT NULL,
	`tier` integer NOT NULL,
	`raised_by` text NOT NULL,
	`raised_at` text NOT NULL,
	`resolved_at` text,
	`details` text,
	CONSTRAINT "chk_coord_subject_kind" CHECK("coordination_escalations"."subject_kind" IN ('delivery','ack','claim','panel','authority','round')),
	CONSTRAINT "chk_coord_tier" CHECK("coordination_escalations"."tier" IN (1,2,3))
);
--> statement-breakpoint
CREATE TABLE `coordination_rounds` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task_id` integer NOT NULL,
	`project` text NOT NULL,
	`round` integer NOT NULL,
	`owner` text NOT NULL,
	`writer` text,
	`reviewers_json` text DEFAULT '[]' NOT NULL,
	`artifact_path` text,
	`frozen_version` text,
	`state` text NOT NULL,
	`opened_at` text NOT NULL,
	`closed_at` text,
	`closed_by` text,
	`closed_version` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_coord_round_state" CHECK("coordination_rounds"."state" IN ('open','closed','invalidated'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_coord_round_task_round` ON `coordination_rounds` (`task_id`,`round`);--> statement-breakpoint
INSERT OR IGNORE INTO `role_permissions` (`role`, `capability`) VALUES ('system','read'),('system','comment');
