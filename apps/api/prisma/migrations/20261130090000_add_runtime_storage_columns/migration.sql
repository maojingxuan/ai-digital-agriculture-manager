ALTER TABLE "devices" ADD COLUMN "running_state" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "disease_diagnoses" ADD COLUMN "video_url" TEXT;
ALTER TABLE "disease_diagnoses" ADD COLUMN "frames_analyzed" INTEGER;
ALTER TABLE "disease_diagnoses" ADD COLUMN "frame_count" INTEGER;
ALTER TABLE "disease_diagnoses" ADD COLUMN "key_frames" JSONB;
