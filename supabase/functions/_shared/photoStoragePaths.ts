// Which storage objects belong to a photos row, for the purge job (and anything else that
// removes a photo's files). A photo is up to three objects in the 'event-photos' bucket:
//   storage_path                      the original (the only one the archive zip contains)
//   thumb_path    = storage_path + ".thumb.jpg"    (photo-thumbnails-2026-11.sql)
//   display_path  = storage_path + ".display.jpg"  (live-slideshow-2026-12.sql)
// The database CHECKs pin the last two to the row's own storage_path; they are re-checked
// here so a row that somehow violated that can never make the service role delete another
// photo's file. Pure module: no Deno APIs, tested under Node.

export const THUMB_SUFFIX = ".thumb.jpg";
export const DISPLAY_SUFFIX = ".display.jpg";

// Columns to select from `photos` when the files are going to be removed.
export const PHOTO_FILE_COLUMNS = "id, storage_path, file_name, thumb_path, display_path";

export interface PhotoFileRow {
  storage_path: string;
  thumb_path?: string | null;
  display_path?: string | null;
}

// Defence in depth for the purge (service role): with an eventId, a path outside
// "<eventId>/" or containing ".." is never returned, even if a row somehow holds one
// (photos-storage-path-pin-2026-12.sql pins this in the database too).
export function photoStoragePaths(photos: PhotoFileRow[], eventId?: string): string[] {
  const out: string[] = [];
  for (const p of photos) {
    if (!p.storage_path) continue;
    if (eventId !== undefined) {
      if (!eventId || !p.storage_path.startsWith(`${eventId}/`) || p.storage_path.includes("..")) continue;
    }
    out.push(p.storage_path);
    if (p.thumb_path && p.thumb_path === p.storage_path + THUMB_SUFFIX) out.push(p.thumb_path);
    if (p.display_path && p.display_path === p.storage_path + DISPLAY_SUFFIX) out.push(p.display_path);
  }
  return out;
}

// Storage remove() takes a bounded list; large events (thousands of photos x 3 files)
// are removed in batches of this size.
export const REMOVE_BATCH_SIZE = 1000;

export function chunk<T>(items: T[], size: number = REMOVE_BATCH_SIZE): T[][] {
  if (!Number.isInteger(size) || size < 1) throw new Error("chunk size must be a positive integer");
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
