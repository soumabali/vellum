ALTER TABLE "design_systems" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "design_systems_deleted_idx" ON "design_systems" USING btree ("deleted_at");