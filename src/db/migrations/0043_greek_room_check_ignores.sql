CREATE TABLE "greek_room_check_ignores" (
	"user_id" integer NOT NULL,
	"project_id" integer NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"rules" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "greek_room_check_ignores_user_id_project_id_pk" PRIMARY KEY("user_id","project_id")
);
--> statement-breakpoint
ALTER TABLE "greek_room_check_ignores" ADD CONSTRAINT "greek_room_check_ignores_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "greek_room_check_ignores" ADD CONSTRAINT "greek_room_check_ignores_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;