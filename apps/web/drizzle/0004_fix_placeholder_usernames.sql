-- Placeholder usernames used to be "driver-" plus 24 characters of a UUID, which
-- always ended in "-". The username rule refuses a trailing hyphen, so those
-- drivers could not save any profile change without inventing a username first.
-- Drop the trailing hyphen from untouched placeholders only, unless the shorter
-- name is already taken (it would then keep its old name, as before).
UPDATE "users" AS u
SET "name" = left(u."name", -1)
WHERE u."name" ~ '^driver-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-$'
  AND NOT EXISTS (
    SELECT 1 FROM "users" AS taken WHERE taken."name" = left(u."name", -1)
  );
