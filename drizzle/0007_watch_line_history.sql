CREATE TABLE "watch_line_history" (
	"watch_id" uuid NOT NULL,
	"text_hash" text NOT NULL,
	"added" boolean DEFAULT false NOT NULL,
	"removed" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "watch_line_history_watch_id_text_hash_pk" PRIMARY KEY("watch_id","text_hash")
);
--> statement-breakpoint
ALTER TABLE "watch_line_history" ADD CONSTRAINT "watch_line_history_watch_id_watches_id_fk" FOREIGN KEY ("watch_id") REFERENCES "public"."watches"("id") ON DELETE cascade ON UPDATE no action;