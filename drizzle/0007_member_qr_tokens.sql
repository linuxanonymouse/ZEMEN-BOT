ALTER TABLE "students" ADD COLUMN "member_token" text;--> statement-breakpoint
ALTER TABLE "students" ADD CONSTRAINT "students_member_token_unique" UNIQUE("member_token");