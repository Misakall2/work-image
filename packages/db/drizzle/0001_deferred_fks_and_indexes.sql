-- Migration 0001: Circular DEFERRABLE INITIALLY DEFERRED composite FKs & expression/ordered indexes
-- Strictly follows Technical Spec §2.5, §2.6, §3.2, and §3.3 steps 3-5.

-- 1. reference_posts circular composite FKs -> reference_post_revisions & post_metric_snapshots
ALTER TABLE "reference_posts"
  ADD CONSTRAINT "fk_reference_posts_current_revision"
  FOREIGN KEY ("current_revision_id", "id", "owner_user_id")
  REFERENCES "public"."reference_post_revisions" ("id", "post_id", "owner_user_id")
  DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "reference_posts"
  ADD CONSTRAINT "fk_reference_posts_first_snapshot"
  FOREIGN KEY ("first_snapshot_id", "id", "owner_user_id")
  REFERENCES "public"."post_metric_snapshots" ("id", "post_id", "owner_user_id")
  DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "reference_posts"
  ADD CONSTRAINT "fk_reference_posts_latest_snapshot"
  FOREIGN KEY ("latest_snapshot_id", "id", "owner_user_id")
  REFERENCES "public"."post_metric_snapshots" ("id", "post_id", "owner_user_id")
  DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint

-- 2. tasks circular composite FKs -> task_releases
ALTER TABLE "tasks"
  ADD CONSTRAINT "fk_tasks_active_release"
  FOREIGN KEY ("active_release_id", "id", "owner_user_id", "account_id", "platform")
  REFERENCES "public"."task_releases" ("id", "task_id", "owner_user_id", "account_id", "platform")
  DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "tasks"
  ADD CONSTRAINT "fk_tasks_latest_published_release"
  FOREIGN KEY ("latest_published_release_id", "id", "owner_user_id", "account_id", "platform")
  REFERENCES "public"."task_releases" ("id", "task_id", "owner_user_id", "account_id", "platform")
  DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint

-- 3. task_image_slots & image_generation_attempts circular composite FKs -> media_assets
ALTER TABLE "task_image_slots"
  ADD CONSTRAINT "fk_task_image_slots_selected_asset"
  FOREIGN KEY ("selected_asset_id", "task_id", "owner_user_id")
  REFERENCES "public"."media_assets" ("id", "task_id", "owner_user_id")
  DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "task_image_slots"
  ADD CONSTRAINT "fk_task_image_slots_shared_from_asset"
  FOREIGN KEY ("shared_from_asset_id", "owner_user_id")
  REFERENCES "public"."media_assets" ("id", "owner_user_id")
  DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "image_generation_attempts"
  ADD CONSTRAINT "fk_image_attempts_ref_asset"
  FOREIGN KEY ("ref_asset_id", "owner_user_id")
  REFERENCES "public"."media_assets" ("id", "owner_user_id")
  DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint

-- 4. Active image generation attempt concurrency guard (Spec §2.5)
CREATE UNIQUE INDEX "uq_active_image_attempt"
  ON "image_generation_attempts" (
    "task_id",
    "slot_id",
    "prompt_hash",
    COALESCE("ref_asset_id"::text, ''),
    "slot_epoch_at_start"
  )
  WHERE "status" IN ('queued', 'running');
--> statement-breakpoint

-- 5. Deterministic same-day-age metric snapshot sampling index (Spec §2.6 & §3.2B)
CREATE INDEX "idx_post_metric_snapshots_sampling"
  ON "post_metric_snapshots" (
    "post_id",
    "day_age",
    "observed_at" DESC,
    "observation_attempt_no" DESC,
    "id" DESC
  );
