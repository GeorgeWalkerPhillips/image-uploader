-- ============================================================================
-- photos-storage-path-pin-2026-12.sql
--
-- Pins photos.storage_path to the row's own event folder.
--
-- THE HOLE: a guest's INSERT policy on public.photos checks event_id / uploaded_by but
-- nothing ties storage_path to the event. A guest could insert a photos row for THEIR
-- event whose storage_path points at ANOTHER event's file ("<other-event>/x.jpg"). When
-- their event is purged, purge-expired-events (service role) would remove that foreign
-- object. thumb_path/display_path are already pinned to "<storage_path>.thumb.jpg" /
-- ".display.jpg", so pinning storage_path closes all three.
--
-- WHAT IT ENFORCES: storage_path = '<event_id>/<name>' where <name> is one or more of
-- [A-Za-z0-9._-]. The app writes `${eventId}/${Date.now()}_${rand}_${safeName}` with
-- safeName sanitised to [a-zA-Z0-9._-] (src/services/uploadService.js), so legitimate
-- uploads match. thumb/display are separate COLUMNS on the same row, not separate rows.
-- No '/' is allowed after the folder, and '..' cannot form a path segment.
--
-- NOT VALID: the constraint is enforced for every new INSERT and every UPDATE of a row,
-- but existing rows are not scanned, so this cannot fail on legacy data.
-- NOTE: the regex is case-sensitive and event_id::text is lowercase; an upload whose
-- eventId was typed in UPPERCASE in the URL would now be rejected. Links/QR codes use the
-- lowercase id from the database.
--
-- Independent of the other migrations; apply after running the PRE-CHECK below.
--
-- ---------------------------------------------------------------------------
-- PRE-CHECK (run first, read-only). Rows that violate the pattern, incl. legacy rows:
--
--   select id, event_id, storage_path, created_at
--     from public.photos
--    where storage_path is null
--       or storage_path !~ ('^' || event_id::text || '/[A-Za-z0-9._-]+$')
--    order by created_at;
--
-- Any rows returned are either legacy naming or the attack above. Inspect them; fix or
-- delete as appropriate BEFORE the VALIDATE step. (Until validated, they stay as-is, but
-- any later UPDATE of such a row will fail the check.)
-- ---------------------------------------------------------------------------
-- ROLLBACK:
--   alter table public.photos drop constraint if exists photos_storage_path_in_event_folder;
-- ============================================================================

do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conname  = 'photos_storage_path_in_event_folder'
       and conrelid = 'public.photos'::regclass
  ) then
    alter table public.photos
      add constraint photos_storage_path_in_event_folder
      check (storage_path ~ ('^' || event_id::text || '/[A-Za-z0-9._-]+$'))
      not valid;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- VALIDATE (separate step; run ONLY once the PRE-CHECK returns 0 rows):
--
--   alter table public.photos validate constraint photos_storage_path_in_event_folder;
-- ---------------------------------------------------------------------------
