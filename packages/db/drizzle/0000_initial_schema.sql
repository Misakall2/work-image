CREATE TABLE "accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"platform_account_code" text NOT NULL,
	"platform_uid" text,
	"nickname" text NOT NULL,
	"profile_url" text,
	"profile_bind_status" text DEFAULT 'pending_profile' NOT NULL,
	"is_my_posting_account" boolean DEFAULT false NOT NULL,
	"phone_group_id" uuid,
	"city" text,
	"trade_role" text,
	"public_title" text,
	"service_area" text,
	"team_advantages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"default_tone" text,
	"default_writing_template_id" uuid,
	"default_quote_presets" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_accounts_owner_platform_code" UNIQUE("owner_user_id","platform","platform_account_code"),
	CONSTRAINT "uq_accounts_id_owner" UNIQUE("id","owner_user_id"),
	CONSTRAINT "uq_accounts_id_owner_platform" UNIQUE("id","owner_user_id","platform"),
	CONSTRAINT "chk_accounts_platform" CHECK ("accounts"."platform" IN ('xhs', 'douyin')),
	CONSTRAINT "chk_accounts_profile_bind_status" CHECK ("accounts"."profile_bind_status" IN ('bound', 'pending_profile'))
);
--> statement-breakpoint
CREATE TABLE "phone_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_phone_groups_owner_name" UNIQUE("owner_user_id","name"),
	CONSTRAINT "uq_phone_groups_id_owner" UNIQUE("id","owner_user_id")
);
--> statement-breakpoint
CREATE TABLE "risk_word_rule_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"is_active" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_risk_word_rule_versions_owner_ver" UNIQUE("owner_user_id","version_no"),
	CONSTRAINT "uq_risk_word_rule_versions_id_owner" UNIQUE("id","owner_user_id")
);
--> statement-breakpoint
CREATE TABLE "template_account_bindings" (
	"owner_user_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	CONSTRAINT "pk_template_account_bindings" PRIMARY KEY("template_id","account_id")
);
--> statement-breakpoint
CREATE TABLE "template_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"content_body" text NOT NULL,
	"input_schema" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"steps_spec" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"dependency_status" text DEFAULT 'ready' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_template_versions_template_ver" UNIQUE("template_id","version_no"),
	CONSTRAINT "uq_template_versions_id_owner" UNIQUE("id","owner_user_id"),
	CONSTRAINT "chk_template_versions_dep_status" CHECK ("template_versions"."dependency_status" IN ('ready', 'missing_dep'))
);
--> statement-breakpoint
CREATE TABLE "templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"is_global" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_templates_id_owner" UNIQUE("id","owner_user_id"),
	CONSTRAINT "chk_templates_kind" CHECK ("templates"."kind" IN ('writing', 'image', 'skill'))
);
--> statement-breakpoint
CREATE TABLE "tool_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"base_url" text NOT NULL,
	"credential_key_version" smallint NOT NULL,
	"encrypted_credentials" "bytea" NOT NULL,
	"allowed_tools" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"capabilities" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"last_tested_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_tool_connections_id_owner" UNIQUE("id","owner_user_id"),
	CONSTRAINT "chk_tool_connections_kind" CHECK ("tool_connections"."kind" IN ('image_relay', 'remote_mcp', 'lingke', 'patrol_source')),
	CONSTRAINT "chk_tool_connections_status" CHECK ("tool_connections"."status" IN ('active', 'disabled', 'error'))
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"username" text NOT NULL,
	"password_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_username_unique" UNIQUE("username")
);
--> statement-breakpoint
CREATE TABLE "device_bind_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"phone_group_id" uuid NOT NULL,
	"token_hash" char(64) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_bind_tokens_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "chk_device_bind_tokens_creator" CHECK ("device_bind_tokens"."created_by_user_id" = "device_bind_tokens"."owner_user_id")
);
--> statement-breakpoint
CREATE TABLE "device_group_audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"action" text NOT NULL,
	"old_phone_group_id" uuid,
	"new_phone_group_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_device_group_audit_actor" CHECK ("device_group_audit_logs"."actor_user_id" = "device_group_audit_logs"."owner_user_id"),
	CONSTRAINT "chk_device_group_audit_action" CHECK ("device_group_audit_logs"."action" IN ('bind', 'rebind', 'revoke'))
);
--> statement-breakpoint
CREATE TABLE "devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"device_type" text NOT NULL,
	"phone_group_id" uuid,
	"device_name" text NOT NULL,
	"bound_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_devices_id_owner" UNIQUE("id","owner_user_id"),
	CONSTRAINT "chk_devices_type_group" CHECK ("devices"."device_type" IN ('pc', 'mobile') AND ("devices"."device_type" = 'pc' OR "devices"."phone_group_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "user_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"session_token_hash" char(64) NOT NULL,
	"csrf_epoch" integer DEFAULT 1 NOT NULL,
	"csrf_token_hash" char(64) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"idle_expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_sessions_session_token_hash_unique" UNIQUE("session_token_hash")
);
--> statement-breakpoint
CREATE TABLE "patrol_account_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"patrol_run_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"status" text NOT NULL,
	"is_empty_verified" boolean DEFAULT false NOT NULL,
	"posts_seen" integer DEFAULT 0 NOT NULL,
	"missing_fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error_code" text,
	"observed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_patrol_account_results_run_account" UNIQUE("patrol_run_id","account_id"),
	CONSTRAINT "chk_patrol_account_results_status" CHECK ("patrol_account_results"."status" IN ('valid', 'partial', 'failed', 'pending_profile'))
);
--> statement-breakpoint
CREATE TABLE "patrol_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"mode" text NOT NULL,
	"adapter_name" text NOT NULL,
	"total_accounts" integer DEFAULT 0 NOT NULL,
	"valid_count" integer DEFAULT 0 NOT NULL,
	"partial_count" integer DEFAULT 0 NOT NULL,
	"failed_count" integer DEFAULT 0 NOT NULL,
	"pending_profile_count" integer DEFAULT 0 NOT NULL,
	"first_candidate_at" timestamp with time zone,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "uq_patrol_runs_id_owner_platform" UNIQUE("id","owner_user_id","platform"),
	CONSTRAINT "chk_patrol_runs_platform" CHECK ("patrol_runs"."platform" IN ('xhs', 'douyin')),
	CONSTRAINT "chk_patrol_runs_mode" CHECK ("patrol_runs"."mode" IN ('scheduled_0900', 'manual_boot', 'history_backfill', 'single_retry'))
);
--> statement-breakpoint
CREATE TABLE "post_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"platform_comment_id" text,
	"is_traceable" boolean DEFAULT false NOT NULL,
	"author_name" text,
	"content" text NOT NULL,
	"commented_at" timestamp with time zone,
	"is_inquiry_detected" boolean DEFAULT false NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "post_metric_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"post_id" uuid NOT NULL,
	"patrol_run_id" uuid NOT NULL,
	"observation_attempt_no" integer DEFAULT 1 NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"observed_date_bj" date NOT NULL,
	"day_age" integer,
	"likes_count" integer,
	"comments_count" integer,
	"is_initial_ingest" boolean DEFAULT false NOT NULL,
	CONSTRAINT "uq_post_metric_snapshots_post_run_attempt" UNIQUE("post_id","patrol_run_id","observation_attempt_no"),
	CONSTRAINT "uq_post_metric_snapshots_id_post_owner" UNIQUE("id","post_id","owner_user_id")
);
--> statement-breakpoint
CREATE TABLE "post_user_read_states" (
	"post_id" uuid PRIMARY KEY NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"last_read_type" text NOT NULL,
	"baseline_snapshot_id" uuid NOT NULL,
	"baseline_observed_at" timestamp with time zone NOT NULL,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_post_user_read_states_type" CHECK ("post_user_read_states"."last_read_type" IN ('detail_viewed', 'dismissed'))
);
--> statement-breakpoint
CREATE TABLE "reference_post_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"revision_no" integer NOT NULL,
	"source" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"content_hash" char(64) NOT NULL,
	"actor_user_id" uuid,
	"patrol_run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_reference_post_revisions_post_rev" UNIQUE("post_id","revision_no"),
	CONSTRAINT "uq_reference_post_revisions_id_post_owner" UNIQUE("id","post_id","owner_user_id"),
	CONSTRAINT "chk_reference_post_revisions_actor" CHECK ("reference_post_revisions"."actor_user_id" IS NULL OR "reference_post_revisions"."actor_user_id" = "reference_post_revisions"."owner_user_id"),
	CONSTRAINT "chk_reference_post_revisions_source" CHECK ("reference_post_revisions"."source" IN ('patrol_fetch', 'manual_fill', 'manual_edit'))
);
--> statement-breakpoint
CREATE TABLE "reference_posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"account_id" uuid NOT NULL,
	"platform_post_id" text NOT NULL,
	"source_type" text NOT NULL,
	"url" text,
	"title" text DEFAULT '' NOT NULL,
	"body" text,
	"body_fetch_status" text DEFAULT 'missing' NOT NULL,
	"current_revision_id" uuid,
	"published_at" timestamp with time zone,
	"published_date_bj" date,
	"first_snapshot_id" uuid,
	"latest_snapshot_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_reference_posts_owner_platform_account_post" UNIQUE("owner_user_id","platform","account_id","platform_post_id"),
	CONSTRAINT "uq_reference_posts_id_owner" UNIQUE("id","owner_user_id"),
	CONSTRAINT "uq_reference_posts_id_owner_platform" UNIQUE("id","owner_user_id","platform"),
	CONSTRAINT "uq_reference_posts_id_owner_account_platform" UNIQUE("id","owner_user_id","account_id","platform"),
	CONSTRAINT "chk_reference_posts_platform" CHECK ("reference_posts"."platform" IN ('xhs', 'douyin')),
	CONSTRAINT "chk_reference_posts_source_type" CHECK ("reference_posts"."source_type" IN ('patrol', 'manual')),
	CONSTRAINT "chk_reference_posts_body_status" CHECK ("reference_posts"."body_fetch_status" IN ('ok', 'missing', 'manual_filled'))
);
--> statement-breakpoint
CREATE TABLE "image_generation_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"slot_id" uuid NOT NULL,
	"attempt_no" integer NOT NULL,
	"idempotency_key" char(64) NOT NULL,
	"endpoint_type" text NOT NULL,
	"model_name" text,
	"prompt_hash" char(64) NOT NULL,
	"rendered_prompt" text NOT NULL,
	"ref_asset_id" uuid,
	"slot_epoch_at_start" integer NOT NULL,
	"relay_job_id" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"error_code" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "image_generation_attempts_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "uq_image_attempts_id_task_owner" UNIQUE("id","task_id","owner_user_id"),
	CONSTRAINT "uq_image_attempts_task_slot_no" UNIQUE("task_id","slot_id","attempt_no"),
	CONSTRAINT "chk_image_attempts_endpoint" CHECK ("image_generation_attempts"."endpoint_type" IN ('generations', 'edits')),
	CONSTRAINT "chk_image_attempts_status" CHECK ("image_generation_attempts"."status" IN ('queued', 'running', 'succeeded', 'succeeded_stale', 'failed', 'uncertain_timeout'))
);
--> statement-breakpoint
CREATE TABLE "media_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"slot_id" uuid,
	"attempt_id" uuid,
	"storage_key" text NOT NULL,
	"sha256" char(64) NOT NULL,
	"mime_type" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"file_size" integer NOT NULL,
	"asset_kind" text NOT NULL,
	"bound_quote_version" integer,
	"quote_edit_regions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"full_image_confirmed_at" timestamp with time zone,
	"full_image_confirmed_quote_version" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_media_assets_id_task_owner" UNIQUE("id","task_id","owner_user_id"),
	CONSTRAINT "uq_media_assets_id_owner" UNIQUE("id","owner_user_id")
);
--> statement-breakpoint
CREATE TABLE "task_copy_drafts" (
	"task_id" uuid PRIMARY KEY NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"hashtags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"content_hash" char(64) NOT NULL,
	"doubao_prompt_rendered" text,
	"template_version_id" uuid,
	"batch_token" text,
	"quote_verified_version" integer,
	"revision" integer DEFAULT 1 NOT NULL,
	"updated_by_device_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "task_copy_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"version_kind" text NOT NULL,
	"is_current" boolean DEFAULT false NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"hashtags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"content_hash" char(64) NOT NULL,
	"doubao_prompt_rendered" text,
	"template_version_id" uuid,
	"created_by_device_id" uuid,
	"submitted_at" timestamp with time zone,
	"superseded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_task_copy_versions_id_task_owner" UNIQUE("id","task_id","owner_user_id"),
	CONSTRAINT "uq_task_copy_versions_task_ver" UNIQUE("task_id","version_no"),
	CONSTRAINT "chk_task_copy_versions_kind" CHECK ("task_copy_versions"."version_kind" IN ('doubao_import', 'manual_checkpoint', 'submitted_review', 'conflict_backup', 'released'))
);
--> statement-breakpoint
CREATE TABLE "task_image_slots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"slot_type" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_cover" boolean DEFAULT false NOT NULL,
	"paragraph_ref" text,
	"visual_desc" text,
	"camera_shot" text,
	"prompt_template_version_id" uuid,
	"slot_vars" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"rendered_prompt" text,
	"selected_asset_id" uuid,
	"parent_slot_id" uuid,
	"shared_from_asset_id" uuid,
	"generation_epoch" integer DEFAULT 1 NOT NULL,
	"needs_recheck" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_task_image_slots_id_task_owner" UNIQUE("id","task_id","owner_user_id"),
	CONSTRAINT "chk_task_image_slots_type" CHECK ("task_image_slots"."slot_type" IN ('before', 'after', 'collage_cover', 'standalone', 'quote_generated', 'quote_edited'))
);
--> statement-breakpoint
CREATE TABLE "task_quote_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"item_name" text NOT NULL,
	"unit" text NOT NULL,
	"amount" numeric,
	"scope_note" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"account_id" uuid NOT NULL,
	"reference_post_id" uuid,
	"reference_post_revision_id" uuid,
	"topic_group_id" uuid,
	"work_status" text DEFAULT 'pending_copy' NOT NULL,
	"account_profile_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"topic_angle" text,
	"trade_focus" text,
	"opening_hook" text,
	"main_selling_point" text,
	"confirmed_facts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"must_keep_items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"selected_comments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"image_mode" text DEFAULT 'before_after' NOT NULL,
	"shared_scene_vars" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"quote_version" integer DEFAULT 1 NOT NULL,
	"has_price" boolean DEFAULT false NOT NULL,
	"active_release_id" uuid,
	"latest_published_release_id" uuid,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_tasks_id_owner" UNIQUE("id","owner_user_id"),
	CONSTRAINT "uq_tasks_id_owner_account_platform" UNIQUE("id","owner_user_id","account_id","platform"),
	CONSTRAINT "chk_tasks_platform" CHECK ("tasks"."platform" IN ('xhs', 'douyin')),
	CONSTRAINT "chk_tasks_work_status" CHECK ("tasks"."work_status" IN ('pending_copy', 'editing', 'pending_review', 'ready_to_publish', 'completed')),
	CONSTRAINT "chk_tasks_image_mode" CHECK ("tasks"."image_mode" IN ('before_after', 'standalone')),
	CONSTRAINT "chk_tasks_ref_revision_requires_post" CHECK ("tasks"."reference_post_revision_id" IS NULL OR "tasks"."reference_post_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "backup_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"backup_date_bj" date NOT NULL,
	"target" text NOT NULL,
	"status" text NOT NULL,
	"storage_key" text,
	"size_bytes" bigint,
	"verified_ok" boolean DEFAULT false NOT NULL,
	"error_summary" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "chk_backup_runs_target" CHECK ("backup_runs"."target" IN ('postgres', 's3_sync')),
	CONSTRAINT "chk_backup_runs_status" CHECK ("backup_runs"."status" IN ('running', 'succeeded', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "button_bindings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"button_key" text NOT NULL,
	"target_type" text NOT NULL,
	"target_template_id" uuid,
	"target_connection_id" uuid,
	"mcp_tool_name" text,
	"contract_hash" char(64),
	"field_mapping" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'disabled' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_button_bindings_key" CHECK ("button_bindings"."button_key" IN ('prepare_doubao', 'check_copy', 'prepare_images')),
	CONSTRAINT "chk_button_bindings_target_xor" CHECK (("button_bindings"."target_type" = 'skill' AND "button_bindings"."target_template_id" IS NOT NULL AND "button_bindings"."target_connection_id" IS NULL) OR ("button_bindings"."target_type" = 'mcp' AND "button_bindings"."target_connection_id" IS NOT NULL AND "button_bindings"."target_template_id" IS NULL)),
	CONSTRAINT "chk_button_bindings_status" CHECK ("button_bindings"."status" IN ('enabled', 'paused_contract_changed', 'disabled'))
);
--> statement-breakpoint
CREATE TABLE "check_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"copy_version_id" uuid,
	"content_hash" char(64) NOT NULL,
	"check_type" text NOT NULL,
	"rule_version_id" uuid,
	"tool_connection_id" uuid,
	"status" text NOT NULL,
	"char_count" integer,
	"placeholder_hits" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"risk_hits" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"dup_numerator" integer,
	"dup_denominator" integer,
	"dup_ratio" numeric,
	"dup_matches" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sanitized_result" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"reviewer_overrides" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_check_runs_type" CHECK ("check_runs"."check_type" IN ('builtin', 'lingke_api', 'lingke_manual', 'mcp')),
	CONSTRAINT "chk_check_runs_status" CHECK ("check_runs"."status" IN ('passed', 'warn', 'blocked', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "daily_schedule_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"schedule_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"schedule_date" date NOT NULL,
	"event_type" text NOT NULL,
	"old_task_id" uuid,
	"new_task_id" uuid,
	"old_source_type" text,
	"new_source_type" text,
	"actor_user_id" uuid NOT NULL,
	"actor_device_id" uuid,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_daily_schedule_events_actor" CHECK ("daily_schedule_events"."actor_user_id" = "daily_schedule_events"."owner_user_id"),
	CONSTRAINT "chk_daily_schedule_events_type" CHECK ("daily_schedule_events"."event_type" IN ('created', 'replaced', 'paused', 'resumed', 'published'))
);
--> statement-breakpoint
CREATE TABLE "daily_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"schedule_date" date NOT NULL,
	"task_id" uuid NOT NULL,
	"source_type" text DEFAULT 'new_today' NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	"is_temp_added" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by_device_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_daily_schedules_account_platform_date" UNIQUE("account_id","platform","schedule_date"),
	CONSTRAINT "uq_daily_schedules_id_owner_account_platform_date" UNIQUE("id","owner_user_id","account_id","platform","schedule_date"),
	CONSTRAINT "chk_daily_schedules_platform" CHECK ("daily_schedules"."platform" IN ('xhs', 'douyin')),
	CONSTRAINT "chk_daily_schedules_source_type" CHECK ("daily_schedules"."source_type" IN ('new_today', 'carry_over')),
	CONSTRAINT "chk_daily_schedules_status" CHECK ("daily_schedules"."status" IN ('planned', 'paused', 'published'))
);
--> statement-breakpoint
CREATE TABLE "publish_match_candidates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"account_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"matched_release_id" uuid NOT NULL,
	"matched_post_id" uuid NOT NULL,
	"first_patrol_run_id" uuid,
	"last_patrol_run_id" uuid,
	"similarity_score" numeric NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_publish_match_candidates_quad" UNIQUE("platform","task_id","matched_release_id","matched_post_id"),
	CONSTRAINT "chk_publish_match_candidates_status" CHECK ("publish_match_candidates"."status" IN ('pending', 'confirmed', 'dismissed')),
	CONSTRAINT "chk_publish_match_candidates_confirmed_refs" CHECK ("publish_match_candidates"."status" <> 'confirmed' OR ("publish_match_candidates"."matched_release_id" IS NOT NULL AND "publish_match_candidates"."matched_post_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "publish_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"account_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"release_id" uuid NOT NULL,
	"is_primary" boolean DEFAULT true NOT NULL,
	"confirm_method" text NOT NULL,
	"platform_post_id" text,
	"platform_post_url" text,
	"platform_published_at" timestamp with time zone,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_publish_records_release" UNIQUE("release_id"),
	CONSTRAINT "chk_publish_records_platform" CHECK ("publish_records"."platform" IN ('xhs', 'douyin')),
	CONSTRAINT "chk_publish_records_confirm_method" CHECK ("publish_records"."confirm_method" IN ('manual', 'patrol_match'))
);
--> statement-breakpoint
CREATE TABLE "release_assets" (
	"release_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"sort_order" integer NOT NULL,
	"is_cover" boolean DEFAULT false NOT NULL,
	"bound_quote_version" integer,
	"audit_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "pk_release_assets" PRIMARY KEY("release_id","asset_id"),
	CONSTRAINT "uq_release_assets_release_sort" UNIQUE("release_id","sort_order")
);
--> statement-breakpoint
CREATE TABLE "release_daily_price_confirmations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"release_id" uuid NOT NULL,
	"confirm_date_bj" date NOT NULL,
	"confirmed_by_device_id" uuid NOT NULL,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_release_daily_price_confirm_release_date" UNIQUE("release_id","confirm_date_bj")
);
--> statement-breakpoint
CREATE TABLE "task_releases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"account_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"release_no" integer NOT NULL,
	"copy_version_id" uuid NOT NULL,
	"content_hash" char(64) NOT NULL,
	"title_snapshot" text NOT NULL,
	"body_snapshot" text NOT NULL,
	"hashtags_snapshot" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"quote_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"quote_version" integer NOT NULL,
	"has_price" boolean DEFAULT false NOT NULL,
	"release_status" text DEFAULT 'active' NOT NULL,
	"was_ever_claimable" boolean DEFAULT true NOT NULL,
	"approved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_date_bj" date NOT NULL,
	CONSTRAINT "uq_task_releases_task_no" UNIQUE("task_id","release_no"),
	CONSTRAINT "uq_task_releases_id_task" UNIQUE("id","task_id"),
	CONSTRAINT "uq_task_releases_id_owner" UNIQUE("id","owner_user_id"),
	CONSTRAINT "uq_task_releases_id_task_owner" UNIQUE("id","task_id","owner_user_id"),
	CONSTRAINT "uq_task_releases_id_task_owner_account_platform" UNIQUE("id","task_id","owner_user_id","account_id","platform"),
	CONSTRAINT "chk_task_releases_platform" CHECK ("task_releases"."platform" IN ('xhs', 'douyin')),
	CONSTRAINT "chk_task_releases_status" CHECK ("task_releases"."release_status" IN ('active', 'suspended', 'superseded', 'published'))
);
--> statement-breakpoint
CREATE TABLE "tool_invocation_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"task_id" uuid,
	"copy_version_id" uuid,
	"connection_id" uuid NOT NULL,
	"action" text NOT NULL,
	"status" text NOT NULL,
	"duration_ms" integer NOT NULL,
	"request_summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"response_summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sanitized_error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_tool_invocation_logs_copy_requires_task" CHECK ("tool_invocation_logs"."copy_version_id" IS NULL OR "tool_invocation_logs"."task_id" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "fk_accounts_phone_group_owner" FOREIGN KEY ("phone_group_id","owner_user_id") REFERENCES "public"."phone_groups"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "fk_accounts_default_template_owner" FOREIGN KEY ("default_writing_template_id","owner_user_id") REFERENCES "public"."templates"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_groups" ADD CONSTRAINT "phone_groups_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_word_rule_versions" ADD CONSTRAINT "risk_word_rule_versions_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "template_account_bindings" ADD CONSTRAINT "template_account_bindings_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "template_account_bindings" ADD CONSTRAINT "fk_template_account_bindings_template_owner" FOREIGN KEY ("template_id","owner_user_id") REFERENCES "public"."templates"("id","owner_user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "template_account_bindings" ADD CONSTRAINT "fk_template_account_bindings_account_owner" FOREIGN KEY ("account_id","owner_user_id") REFERENCES "public"."accounts"("id","owner_user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "template_versions" ADD CONSTRAINT "template_versions_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "template_versions" ADD CONSTRAINT "fk_template_versions_template_owner" FOREIGN KEY ("template_id","owner_user_id") REFERENCES "public"."templates"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "templates" ADD CONSTRAINT "templates_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_connections" ADD CONSTRAINT "tool_connections_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_bind_tokens" ADD CONSTRAINT "device_bind_tokens_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_bind_tokens" ADD CONSTRAINT "device_bind_tokens_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_bind_tokens" ADD CONSTRAINT "fk_device_bind_tokens_phone_group_owner" FOREIGN KEY ("phone_group_id","owner_user_id") REFERENCES "public"."phone_groups"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_group_audit_logs" ADD CONSTRAINT "device_group_audit_logs_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_group_audit_logs" ADD CONSTRAINT "device_group_audit_logs_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_group_audit_logs" ADD CONSTRAINT "fk_device_group_audit_device_owner" FOREIGN KEY ("device_id","owner_user_id") REFERENCES "public"."devices"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_group_audit_logs" ADD CONSTRAINT "fk_device_group_audit_old_group_owner" FOREIGN KEY ("old_phone_group_id","owner_user_id") REFERENCES "public"."phone_groups"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_group_audit_logs" ADD CONSTRAINT "fk_device_group_audit_new_group_owner" FOREIGN KEY ("new_phone_group_id","owner_user_id") REFERENCES "public"."phone_groups"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "fk_devices_phone_group_owner" FOREIGN KEY ("phone_group_id","owner_user_id") REFERENCES "public"."phone_groups"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_sessions" ADD CONSTRAINT "fk_user_sessions_device_user" FOREIGN KEY ("device_id","user_id") REFERENCES "public"."devices"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "patrol_account_results" ADD CONSTRAINT "patrol_account_results_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "patrol_account_results" ADD CONSTRAINT "fk_patrol_account_results_run" FOREIGN KEY ("patrol_run_id","owner_user_id","platform") REFERENCES "public"."patrol_runs"("id","owner_user_id","platform") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "patrol_account_results" ADD CONSTRAINT "fk_patrol_account_results_account" FOREIGN KEY ("account_id","owner_user_id","platform") REFERENCES "public"."accounts"("id","owner_user_id","platform") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "patrol_runs" ADD CONSTRAINT "patrol_runs_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_comments" ADD CONSTRAINT "post_comments_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_comments" ADD CONSTRAINT "fk_post_comments_post_owner" FOREIGN KEY ("post_id","owner_user_id") REFERENCES "public"."reference_posts"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_metric_snapshots" ADD CONSTRAINT "post_metric_snapshots_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_metric_snapshots" ADD CONSTRAINT "fk_post_metric_snapshots_post" FOREIGN KEY ("post_id","owner_user_id","platform") REFERENCES "public"."reference_posts"("id","owner_user_id","platform") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_metric_snapshots" ADD CONSTRAINT "fk_post_metric_snapshots_patrol_run" FOREIGN KEY ("patrol_run_id","owner_user_id","platform") REFERENCES "public"."patrol_runs"("id","owner_user_id","platform") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_user_read_states" ADD CONSTRAINT "post_user_read_states_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_user_read_states" ADD CONSTRAINT "fk_post_user_read_states_post_owner" FOREIGN KEY ("post_id","owner_user_id") REFERENCES "public"."reference_posts"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_user_read_states" ADD CONSTRAINT "fk_post_user_read_states_snapshot" FOREIGN KEY ("baseline_snapshot_id","post_id","owner_user_id") REFERENCES "public"."post_metric_snapshots"("id","post_id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reference_post_revisions" ADD CONSTRAINT "reference_post_revisions_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reference_post_revisions" ADD CONSTRAINT "reference_post_revisions_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reference_post_revisions" ADD CONSTRAINT "fk_reference_post_revisions_post" FOREIGN KEY ("post_id","owner_user_id","platform") REFERENCES "public"."reference_posts"("id","owner_user_id","platform") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reference_post_revisions" ADD CONSTRAINT "fk_reference_post_revisions_patrol_run" FOREIGN KEY ("patrol_run_id","owner_user_id","platform") REFERENCES "public"."patrol_runs"("id","owner_user_id","platform") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reference_posts" ADD CONSTRAINT "reference_posts_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reference_posts" ADD CONSTRAINT "fk_reference_posts_account" FOREIGN KEY ("account_id","owner_user_id","platform") REFERENCES "public"."accounts"("id","owner_user_id","platform") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "image_generation_attempts" ADD CONSTRAINT "image_generation_attempts_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "image_generation_attempts" ADD CONSTRAINT "fk_image_attempts_task_owner" FOREIGN KEY ("task_id","owner_user_id") REFERENCES "public"."tasks"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "image_generation_attempts" ADD CONSTRAINT "fk_image_attempts_slot" FOREIGN KEY ("slot_id","task_id","owner_user_id") REFERENCES "public"."task_image_slots"("id","task_id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "fk_media_assets_task_owner" FOREIGN KEY ("task_id","owner_user_id") REFERENCES "public"."tasks"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "fk_media_assets_slot" FOREIGN KEY ("slot_id","task_id","owner_user_id") REFERENCES "public"."task_image_slots"("id","task_id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "fk_media_assets_attempt" FOREIGN KEY ("attempt_id","task_id","owner_user_id") REFERENCES "public"."image_generation_attempts"("id","task_id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_copy_drafts" ADD CONSTRAINT "task_copy_drafts_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_copy_drafts" ADD CONSTRAINT "fk_task_copy_drafts_task_owner" FOREIGN KEY ("task_id","owner_user_id") REFERENCES "public"."tasks"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_copy_drafts" ADD CONSTRAINT "fk_task_copy_drafts_template_version_owner" FOREIGN KEY ("template_version_id","owner_user_id") REFERENCES "public"."template_versions"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_copy_drafts" ADD CONSTRAINT "fk_task_copy_drafts_device_owner" FOREIGN KEY ("updated_by_device_id","owner_user_id") REFERENCES "public"."devices"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_copy_versions" ADD CONSTRAINT "task_copy_versions_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_copy_versions" ADD CONSTRAINT "fk_task_copy_versions_task_owner" FOREIGN KEY ("task_id","owner_user_id") REFERENCES "public"."tasks"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_copy_versions" ADD CONSTRAINT "fk_task_copy_versions_template_version_owner" FOREIGN KEY ("template_version_id","owner_user_id") REFERENCES "public"."template_versions"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_copy_versions" ADD CONSTRAINT "fk_task_copy_versions_device_owner" FOREIGN KEY ("created_by_device_id","owner_user_id") REFERENCES "public"."devices"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_image_slots" ADD CONSTRAINT "task_image_slots_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_image_slots" ADD CONSTRAINT "fk_task_image_slots_task_owner" FOREIGN KEY ("task_id","owner_user_id") REFERENCES "public"."tasks"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_image_slots" ADD CONSTRAINT "fk_task_image_slots_prompt_template_owner" FOREIGN KEY ("prompt_template_version_id","owner_user_id") REFERENCES "public"."template_versions"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_image_slots" ADD CONSTRAINT "fk_task_image_slots_parent_slot" FOREIGN KEY ("parent_slot_id","task_id","owner_user_id") REFERENCES "public"."task_image_slots"("id","task_id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_quote_items" ADD CONSTRAINT "task_quote_items_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_quote_items" ADD CONSTRAINT "fk_task_quote_items_task_owner" FOREIGN KEY ("task_id","owner_user_id") REFERENCES "public"."tasks"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "fk_tasks_account_owner_platform" FOREIGN KEY ("account_id","owner_user_id","platform") REFERENCES "public"."accounts"("id","owner_user_id","platform") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "fk_tasks_reference_post_owner" FOREIGN KEY ("reference_post_id","owner_user_id") REFERENCES "public"."reference_posts"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "fk_tasks_reference_post_revision" FOREIGN KEY ("reference_post_revision_id","reference_post_id","owner_user_id") REFERENCES "public"."reference_post_revisions"("id","post_id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "button_bindings" ADD CONSTRAINT "button_bindings_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "button_bindings" ADD CONSTRAINT "fk_button_bindings_template_owner" FOREIGN KEY ("target_template_id","owner_user_id") REFERENCES "public"."templates"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "button_bindings" ADD CONSTRAINT "fk_button_bindings_connection_owner" FOREIGN KEY ("target_connection_id","owner_user_id") REFERENCES "public"."tool_connections"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_runs" ADD CONSTRAINT "check_runs_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_runs" ADD CONSTRAINT "fk_check_runs_task_owner" FOREIGN KEY ("task_id","owner_user_id") REFERENCES "public"."tasks"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_runs" ADD CONSTRAINT "fk_check_runs_copy_version" FOREIGN KEY ("copy_version_id","task_id","owner_user_id") REFERENCES "public"."task_copy_versions"("id","task_id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_runs" ADD CONSTRAINT "fk_check_runs_rule_version" FOREIGN KEY ("rule_version_id","owner_user_id") REFERENCES "public"."risk_word_rule_versions"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "check_runs" ADD CONSTRAINT "fk_check_runs_tool_connection" FOREIGN KEY ("tool_connection_id","owner_user_id") REFERENCES "public"."tool_connections"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_schedule_events" ADD CONSTRAINT "daily_schedule_events_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_schedule_events" ADD CONSTRAINT "daily_schedule_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_schedule_events" ADD CONSTRAINT "fk_daily_schedule_events_schedule" FOREIGN KEY ("schedule_id","owner_user_id","account_id","platform","schedule_date") REFERENCES "public"."daily_schedules"("id","owner_user_id","account_id","platform","schedule_date") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_schedule_events" ADD CONSTRAINT "fk_daily_schedule_events_account" FOREIGN KEY ("account_id","owner_user_id","platform") REFERENCES "public"."accounts"("id","owner_user_id","platform") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_schedule_events" ADD CONSTRAINT "fk_daily_schedule_events_old_task" FOREIGN KEY ("old_task_id","owner_user_id","account_id","platform") REFERENCES "public"."tasks"("id","owner_user_id","account_id","platform") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_schedule_events" ADD CONSTRAINT "fk_daily_schedule_events_new_task" FOREIGN KEY ("new_task_id","owner_user_id","account_id","platform") REFERENCES "public"."tasks"("id","owner_user_id","account_id","platform") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_schedule_events" ADD CONSTRAINT "fk_daily_schedule_events_actor_device" FOREIGN KEY ("actor_device_id","owner_user_id") REFERENCES "public"."devices"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_schedules" ADD CONSTRAINT "daily_schedules_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_schedules" ADD CONSTRAINT "fk_daily_schedules_account" FOREIGN KEY ("account_id","owner_user_id","platform") REFERENCES "public"."accounts"("id","owner_user_id","platform") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_schedules" ADD CONSTRAINT "fk_daily_schedules_task" FOREIGN KEY ("task_id","owner_user_id","account_id","platform") REFERENCES "public"."tasks"("id","owner_user_id","account_id","platform") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_schedules" ADD CONSTRAINT "fk_daily_schedules_device" FOREIGN KEY ("updated_by_device_id","owner_user_id") REFERENCES "public"."devices"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publish_match_candidates" ADD CONSTRAINT "publish_match_candidates_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publish_match_candidates" ADD CONSTRAINT "fk_publish_match_candidates_task" FOREIGN KEY ("task_id","owner_user_id","account_id","platform") REFERENCES "public"."tasks"("id","owner_user_id","account_id","platform") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publish_match_candidates" ADD CONSTRAINT "fk_publish_match_candidates_release" FOREIGN KEY ("matched_release_id","task_id","owner_user_id","account_id","platform") REFERENCES "public"."task_releases"("id","task_id","owner_user_id","account_id","platform") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publish_match_candidates" ADD CONSTRAINT "fk_publish_match_candidates_post" FOREIGN KEY ("matched_post_id","owner_user_id","account_id","platform") REFERENCES "public"."reference_posts"("id","owner_user_id","account_id","platform") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publish_match_candidates" ADD CONSTRAINT "fk_publish_match_candidates_first_patrol" FOREIGN KEY ("first_patrol_run_id","owner_user_id","platform") REFERENCES "public"."patrol_runs"("id","owner_user_id","platform") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publish_match_candidates" ADD CONSTRAINT "fk_publish_match_candidates_last_patrol" FOREIGN KEY ("last_patrol_run_id","owner_user_id","platform") REFERENCES "public"."patrol_runs"("id","owner_user_id","platform") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publish_records" ADD CONSTRAINT "publish_records_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "publish_records" ADD CONSTRAINT "fk_publish_records_release_full" FOREIGN KEY ("release_id","task_id","owner_user_id","account_id","platform") REFERENCES "public"."task_releases"("id","task_id","owner_user_id","account_id","platform") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_assets" ADD CONSTRAINT "release_assets_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_assets" ADD CONSTRAINT "fk_release_assets_release_task_owner" FOREIGN KEY ("release_id","task_id","owner_user_id") REFERENCES "public"."task_releases"("id","task_id","owner_user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_assets" ADD CONSTRAINT "fk_release_assets_asset_task_owner" FOREIGN KEY ("asset_id","task_id","owner_user_id") REFERENCES "public"."media_assets"("id","task_id","owner_user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_daily_price_confirmations" ADD CONSTRAINT "release_daily_price_confirmations_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_daily_price_confirmations" ADD CONSTRAINT "fk_release_daily_price_confirm_release" FOREIGN KEY ("release_id","owner_user_id") REFERENCES "public"."task_releases"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_daily_price_confirmations" ADD CONSTRAINT "fk_release_daily_price_confirm_device" FOREIGN KEY ("confirmed_by_device_id","owner_user_id") REFERENCES "public"."devices"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_releases" ADD CONSTRAINT "task_releases_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_releases" ADD CONSTRAINT "fk_task_releases_task" FOREIGN KEY ("task_id","owner_user_id","account_id","platform") REFERENCES "public"."tasks"("id","owner_user_id","account_id","platform") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_releases" ADD CONSTRAINT "fk_task_releases_copy_version" FOREIGN KEY ("copy_version_id","task_id","owner_user_id") REFERENCES "public"."task_copy_versions"("id","task_id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_invocation_logs" ADD CONSTRAINT "tool_invocation_logs_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_invocation_logs" ADD CONSTRAINT "fk_tool_invocation_logs_task_owner" FOREIGN KEY ("task_id","owner_user_id") REFERENCES "public"."tasks"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_invocation_logs" ADD CONSTRAINT "fk_tool_invocation_logs_copy_version" FOREIGN KEY ("copy_version_id","task_id","owner_user_id") REFERENCES "public"."task_copy_versions"("id","task_id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tool_invocation_logs" ADD CONSTRAINT "fk_tool_invocation_logs_connection_owner" FOREIGN KEY ("connection_id","owner_user_id") REFERENCES "public"."tool_connections"("id","owner_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_risk_word_rule_versions_active_owner" ON "risk_word_rule_versions" USING btree ("owner_user_id") WHERE "risk_word_rule_versions"."is_active" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_post_comments_post_platform_comment" ON "post_comments" USING btree ("post_id","platform_comment_id") WHERE "post_comments"."platform_comment_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_task_copy_versions_current_task" ON "task_copy_versions" USING btree ("task_id") WHERE "task_copy_versions"."is_current" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_publish_records_platform_post" ON "publish_records" USING btree ("platform","platform_post_id") WHERE "publish_records"."platform_post_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_publish_records_primary_task_platform" ON "publish_records" USING btree ("task_id","platform") WHERE "publish_records"."is_primary" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_release_assets_cover" ON "release_assets" USING btree ("release_id") WHERE "release_assets"."is_cover" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_task_releases_active_task" ON "task_releases" USING btree ("task_id") WHERE "task_releases"."release_status" = 'active';