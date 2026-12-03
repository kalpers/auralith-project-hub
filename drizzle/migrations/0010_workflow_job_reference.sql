ALTER TABLE "workflows" DROP CONSTRAINT "workflows_move_job_id_background_jobs_id_fk";
--> statement-breakpoint
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_move_job_id_background_jobs_id_fk" FOREIGN KEY ("move_job_id") REFERENCES "public"."background_jobs"("id") ON DELETE set null ON UPDATE no action;