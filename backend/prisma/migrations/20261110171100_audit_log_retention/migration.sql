-- Preserve the event-time identities before removing the live-row dependencies.
ALTER TABLE "audit_logs"
  ADD COLUMN "organization_name" TEXT,
  ADD COLUMN "actor_user_id" UUID,
  ADD COLUMN "actor_name" TEXT,
  ADD COLUMN "actor_email" TEXT,
  ADD COLUMN "actor_role" "membership_role";

UPDATE "audit_logs" AS audit
SET "organization_name" = organization."name"
FROM "organizations" AS organization
WHERE organization."id" = audit."organization_id";

UPDATE "audit_logs" AS audit
SET
  "actor_user_id" = app_user."id",
  "actor_name" = app_user."name",
  "actor_email" = app_user."email",
  "actor_role" = membership."role"
FROM "memberships" AS membership
JOIN "users" AS app_user ON app_user."id" = membership."user_id"
WHERE membership."id" = audit."actor_membership_id"
  AND membership."organization_id" = audit."organization_id";

UPDATE "audit_logs"
SET "actor_name" = 'System'
WHERE "actor_name" IS NULL;

ALTER TABLE "audit_logs"
  ALTER COLUMN "organization_name" SET NOT NULL,
  ALTER COLUMN "actor_name" SET NOT NULL;

ALTER TABLE "audit_logs"
  DROP CONSTRAINT "audit_logs_organization_id_fkey",
  DROP CONSTRAINT "audit_logs_actor_membership_id_organization_id_fkey";

CREATE FUNCTION public.prevent_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    MESSAGE = format('audit_logs is append-only; %s is not permitted', TG_OP);
  RETURN NULL;
END;
$$;

CREATE TRIGGER audit_logs_reject_update_delete
BEFORE UPDATE OR DELETE ON "audit_logs"
FOR EACH ROW
EXECUTE FUNCTION public.prevent_audit_log_mutation();

CREATE TRIGGER audit_logs_reject_truncate
BEFORE TRUNCATE ON "audit_logs"
FOR EACH STATEMENT
EXECUTE FUNCTION public.prevent_audit_log_mutation();
