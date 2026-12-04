-- Store map save times with a time zone (maps.updated_at TIMESTAMP -> TIMESTAMPTZ).
-- The stored values were written by clock_timestamp() in the database's UTC
-- session time zone, so they are read as UTC. Safe to run more than once: it
-- only converts the column while it is still TIMESTAMP.
-- Apply: psql "$DATABASE_URL" -f server/db/migrate_maps_updated_at_timestamptz.sql
-- Clients holding a version read before this runs get one 409 on their next
-- save (the version text gains a "+00" offset) and reload the map.
DO $$
BEGIN
  IF (SELECT data_type FROM information_schema.columns
      WHERE table_name = 'maps' AND column_name = 'updated_at') = 'timestamp without time zone' THEN
    ALTER TABLE maps
      ALTER COLUMN updated_at TYPE TIMESTAMPTZ USING updated_at AT TIME ZONE 'UTC';
  END IF;
END $$;
