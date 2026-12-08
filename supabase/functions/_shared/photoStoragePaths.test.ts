// Tests for which storage objects the purge job removes with a photo, plus source-level
// guards that purge-expired-events/index.ts actually uses them (the Edge Function itself
// needs Deno + esm.sh and cannot run under Node). Fictional data only.
//
// Run from the repo root (source-guard tests read files relative to it).
//   npx esbuild supabase/functions/_shared/photoStoragePaths.test.ts --bundle \
//     --platform=node --format=esm --outfile=/tmp/photoStoragePaths.test.mjs \
//     && node --test /tmp/photoStoragePaths.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { photoStoragePaths, chunk, REMOVE_BATCH_SIZE, PHOTO_FILE_COLUMNS, THUMB_SUFFIX, DISPLAY_SUFFIX } from "./photoStoragePaths";

const E = "11111111-1111-1111-1111-111111111111";

test("removes original, thumbnail and display variant together", () => {
  const sp = `${E}/a.jpg`;
  const paths = photoStoragePaths([{ storage_path: sp, thumb_path: sp + THUMB_SUFFIX, display_path: sp + DISPLAY_SUFFIX }]);
  assert.deepEqual(paths, [sp, sp + ".thumb.jpg", sp + ".display.jpg"]);
});

test("photos without variants (old rows, failed best-effort uploads) only remove the original", () => {
  const paths = photoStoragePaths([
    { storage_path: `${E}/a.jpg` },
    { storage_path: `${E}/b.jpg`, thumb_path: null, display_path: null },
    { storage_path: `${E}/c.jpg`, thumb_path: `${E}/c.jpg.thumb.jpg`, display_path: null },
    { storage_path: `${E}/d.jpg`, thumb_path: null, display_path: `${E}/d.jpg.display.jpg` },
  ]);
  assert.deepEqual(paths, [
    `${E}/a.jpg`, `${E}/b.jpg`, `${E}/c.jpg`, `${E}/c.jpg.thumb.jpg`, `${E}/d.jpg`, `${E}/d.jpg.display.jpg`,
  ]);
});

test("a variant that does not belong to its own row is never removed (defence in depth)", () => {
  const paths = photoStoragePaths([
    { storage_path: `${E}/a.jpg`, thumb_path: "OTHER/x.jpg.thumb.jpg", display_path: "OTHER/x.jpg.display.jpg" },
  ]);
  assert.deepEqual(paths, [`${E}/a.jpg`]);
});

test("empty input and rows with no storage_path yield nothing", () => {
  assert.deepEqual(photoStoragePaths([]), []);
  assert.deepEqual(photoStoragePaths([{ storage_path: "" , display_path: ".display.jpg" }]), []);
});

test("with an eventId, foreign-folder and traversal paths are skipped, along with their variants", () => {
  const O = "22222222-2222-2222-2222-222222222222";
  const paths = photoStoragePaths(
    [
      { storage_path: `${E}/ok.jpg`, thumb_path: `${E}/ok.jpg.thumb.jpg` },
      { storage_path: `${O}/theirs.jpg`, thumb_path: `${O}/theirs.jpg.thumb.jpg`, display_path: `${O}/theirs.jpg.display.jpg` },
      { storage_path: `${E}/../${O}/theirs.jpg` },
      { storage_path: `${E}/..x/a.jpg..` },
      { storage_path: `${E}` },
      { storage_path: `${E}x/a.jpg` },
      { storage_path: `/${E}/a.jpg` },
    ],
    E
  );
  assert.deepEqual(paths, [`${E}/ok.jpg`, `${E}/ok.jpg.thumb.jpg`]);
});

test("an empty eventId skips everything rather than disabling the check", () => {
  assert.deepEqual(photoStoragePaths([{ storage_path: `${E}/a.jpg` }], ""), []);
});

test("without an eventId behaviour is unchanged", () => {
  assert.deepEqual(photoStoragePaths([{ storage_path: "OTHER/a.jpg" }]), ["OTHER/a.jpg"]);
});

test("chunk splits into batches of at most 1000 in order, losing nothing", () => {
  assert.equal(REMOVE_BATCH_SIZE, 1000);
  const items = Array.from({ length: 2501 }, (_, i) => i);
  const b = chunk(items);
  assert.deepEqual(b.map((x) => x.length), [1000, 1000, 501]);
  assert.deepEqual(b.flat(), items);
  assert.deepEqual(chunk(Array.from({ length: 1000 }, (_, i) => i)).length, 1);
  assert.deepEqual(chunk([]), []);
  assert.deepEqual(chunk([1, 2, 3], 2), [[1, 2], [3]]);
  assert.throws(() => chunk([1], 0));
});

test("the purge query selects every column the path helper needs", () => {
  for (const col of ["storage_path", "thumb_path", "display_path", "file_name"]) {
    assert.ok(PHOTO_FILE_COLUMNS.split(",").map((c) => c.trim()).includes(col), `missing ${col}`);
  }
});

const indexSrc = readFileSync("supabase/functions/purge-expired-events/index.ts", "utf8");

test("purge-expired-events removes photos' files through the shared helper and selects display_path", () => {
  assert.match(indexSrc, /photoStoragePaths\(photos, event\.id\)/);
  assert.match(indexSrc, /chunk\(storagePaths\)/);
  assert.ok(!/\.remove\(storagePaths\)/.test(indexSrc), "must remove in batches");
  assert.match(indexSrc, /\.select\(PHOTO_FILE_COLUMNS\)/);
  assert.match(indexSrc, /from "\.\.\/_shared\/photoStoragePaths\.ts"/);
});

test("the archive zip step downloads originals only (storage_path), never the variants", () => {
  const zipLoop = indexSrc.slice(indexSrc.indexOf("for (const photo of photos)"), indexSrc.indexOf("await flushPart();\n\n  // Every part"));
  assert.ok(zipLoop.includes(".download(photo.storage_path)"));
  assert.ok(!/display_path|thumb_path/.test(zipLoop));
});

test("live-slideshow SQL keeps the orphan sweep from deleting display files", () => {
  const sql = readFileSync("live-slideshow-2026-12.sql", "utf8");
  const referenced = sql.slice(sql.indexOf("function public.event_photo_path_is_referenced"));
  assert.match(referenced, /p\.display_path = p_name/);
  assert.match(referenced, /p\.display_path = o\.name/);
});
