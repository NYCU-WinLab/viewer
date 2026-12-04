ALTER TABLE "articles" ADD COLUMN "translations" jsonb;--> statement-breakpoint
ALTER TABLE "articles" ADD COLUMN "glossary" jsonb;--> statement-breakpoint
ALTER TABLE "articles" ADD COLUMN "translation_status" text;