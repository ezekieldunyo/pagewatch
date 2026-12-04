CREATE TABLE "watch_noise" (
	"watch_id" uuid NOT NULL,
	"block_key" text NOT NULL,
	"history" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "watch_noise_watch_id_block_key_pk" PRIMARY KEY("watch_id","block_key")
);
--> statement-breakpoint
ALTER TABLE "watch_noise" ADD CONSTRAINT "watch_noise_watch_id_watches_id_fk" FOREIGN KEY ("watch_id") REFERENCES "public"."watches"("id") ON DELETE cascade ON UPDATE no action;