CREATE TABLE "greek_room_corpus_results" (
	"project_id" integer NOT NULL,
	"selectors" text NOT NULL,
	"version" text NOT NULL,
	"preview" boolean NOT NULL,
	"fingerprint" text NOT NULL,
	"completed_at" timestamp with time zone NOT NULL,
	"insufficient_text" boolean NOT NULL,
	"chapters" jsonb NOT NULL,
	"provider_version" jsonb NOT NULL,
	CONSTRAINT "greek_room_corpus_results_project_id_selectors_version_preview_pk" PRIMARY KEY("project_id","selectors","version","preview")
);
--> statement-breakpoint
ALTER TABLE "greek_room_corpus_results" ADD CONSTRAINT "greek_room_corpus_results_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;