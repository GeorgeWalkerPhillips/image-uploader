# Live Slideshow — spec (draft for approval)

Status: **proposal, nothing built.** Written 8 Dec 2026 against the code on `main`.

## 1. What and why

As guests upload photos, they appear on a full-screen slideshow that the organizer
puts on a TV or projector at the event. New photos show up within seconds.

Why build it:
- **Visible at the event.** Every guest sees the product working, which is free word of mouth.
- **Upsell.** Today the step from Gathering (R179) to Big Day (R399) is only more guests and more photos each. This gives it a visible reason.
- **Gives guests a reason to upload during the event** instead of afterwards.

### Who gets it

| Tier | Slideshow |
|---|---|
| Taster (free) | No (see open question 5) |
| Gathering (R179, 25 guests) | No |
| Big Day (R399, 50 guests) | No (see 1.1) |
| **The Whole Reel (R999)** | **Yes: headline feature** |

Rule, enforced in the database: `tier = 'unlimited' AND is_paid`. The rule lives in one SQL
function (`tier_has_slideshow`) plus one flag in `pricingTiers.js`, so widening it to Big Day
later is a one-line change, not a rebuild.

### 1.1 Why Whole Reel only (decision 8 Dec, from production data)

The first draft put the slideshow on Big Day and Whole Reel. That makes it a Big Day upsell
but does nothing for the tier you want people buying, so it was dropped from Big Day. What the
data says about the Whole Reel today (small numbers, so treat as signals not proof):

- **No one has bought it at the current price.** All 3 paid "unlimited" events are from July
  (before the Sept pricing rework), and none had any photos. Since the rework: 0 paid.
- **It is the most-abandoned tier.** 8 Whole Reel events were created and never paid, more than
  Big Day (5) or Gathering (6).
- **Nobody needs its headline numbers yet.** Our biggest real event (the 28 Nov wedding, Big Day)
  had 36 guests and 123 photos, well inside Big Day's 50 guests / 25 photos each. "500 guests"
  is not a reason to pay R999 for most of our customers.

So the Whole Reel needs a tangible, visible reason to exist. The slideshow is that, together
with the Wedding Planner (R199 value) that is already included. Candidates to add alongside it,
all cheap for us to run (not part of this spec, to be decided separately): longer photo
retention, printable QR table cards, a "best of" download. Price (R999 vs lower) is a separate
question to revisit after seeing buyer behaviour; the nudge emails can ask abandoners what
stopped them.

## 2. How it works (user view)

**Organizer** (admin page, event card, Big Day / Whole Reel only):
1. Taps **Live slideshow → Turn on**. Gets a link and QR code, plus **Open on this device**.
2. Opens the link on the venue laptop / TV browser. No login needed on the TV.
3. Settings: **Hold new photos for my approval** (off by default), **Seconds per photo** (5/8/12), **Show join QR on screen** (on). Guest names are never shown on screen.
4. In the event gallery, every photo has **Hide from slideshow**. With approval on, a queue shows **Approve / Hide**.
5. **Turn off / New link** revokes the old link instantly.

**Display screen** (`/live`, full screen, black background):
- Cross-fades through the event's photos. A photo that has just arrived jumps the queue and shows next; after that, everything loops.
- **Join overlay, designed not to annoy** (decision 8 Dec: yes, but tasteful): the photos get the whole screen. A small frosted-glass chip (QR ~80px + "Add your photos") fades in at the bottom corner for ~10 seconds every couple of minutes, then fades away; in between, only a tiny, low-opacity `valere` wordmark stays in the opposite corner. Never over faces: it sits in a fixed corner with a soft shadow, no animation beyond the fade. The organizer can switch the QR off; the wordmark stays. With no photos yet, the QR is shown large and centred.
- Keeps the screen awake, has a full-screen button, recovers by itself from Wi-Fi drops.
- Empty state: a large QR code — "Scan to add the first photo".

**Guests** are unaffected, apart from a slightly longer upload (see 4.3).

## 3. Data model (new file `live-slideshow-2026-12.sql`, applied by hand, added to `SUPABASE_SETUP.md`)

Follows the existing patterns (`event_discounts`: service/definer-only tables, RLS on, no client policies).

```
-- eligibility, single source of truth (mirrors pricingTiers.js; see sync points)
function tier_has_slideshow(tier text) returns boolean   -- growth, unlimited

table event_slideshows (                 -- RLS ON, NO policies: reachable only via the RPCs below
  event_id uuid primary key references events(id) on delete cascade,
  token text not null unique,            -- 64 hex (256 bit), generated server-side
  hold_new boolean not null default false,
  show_qr boolean not null default true,
  seconds_per_photo int not null default 8 check (seconds_per_photo in (5,8,12)),
  created_at timestamptz not null default now(),
  revoked_at timestamptz                 -- set by "Turn off"; "New link" replaces token
)

photos.display_path text                 -- ~1600px variant; CHECK pins it to storage_path || '.display.jpg'
                                         -- (same trick as thumb_path, so a client can't point at another event's file)
photos.slideshow_approved boolean not null default true
                                         -- BEFORE INSERT trigger forces it to NOT hold_new for that event;
                                         -- a guest can never insert themselves as approved
```

Event owner already has full manage rights on their photos
(`event-owner-photos-fix.sql`), so hide/approve is an UPDATE of `slideshow_approved`.
Guests cannot update photos.

### RPCs (all `SECURITY DEFINER`, `search_path` pinned, `EXECUTE` revoked from `public`)

| RPC | Callable by | Does |
|---|---|---|
| `enable_slideshow(p_event_id)` | authenticated owner | Checks `auth.uid() = events.created_by`, **non-anonymous**, `is_paid`, `tier_has_slideshow`. Creates the row or issues a new token (revoking the old). Returns the token. |
| `get_slideshow_settings(p_event_id)` / `update_slideshow_settings(...)` | owner | Read/change the settings; `revoked_at` handling. |
| `disable_slideshow(p_event_id)` | owner | Sets `revoked_at`. |
| `slideshow_feed(p_token, p_after timestamptz, p_limit int)` | **anon** (the TV) | Re-checks everything on **every call**: token matches, not revoked, event still paid and eligible, event not past its expiry. Returns at most 50 rows: `id, display_path (or thumb_path fallback), uploaded_at`, only `slideshow_approved`; never uploader names. Plus the event name, join URL and `show_qr` / `seconds_per_photo`. Returns nothing (not an error detail) for a bad token. |

Because eligibility is re-checked in `slideshow_feed`, there is no way to get a working
feed for a Taster/Gathering event even by calling the API directly.

## 4. Implementation

### 4.1 Display screen — new lazy chunk `src/live/` (route `/live`)
- Token travels in the **URL fragment** (`/live#t=<token>`), never sent to a server in a request line or logged by Vercel. Same pattern as the wedding invite links.
- **Updates by polling** `slideshow_feed` every 6 s with `p_after = newest seen` (one small query). No Realtime needed: an anonymous screen cannot subscribe to a table it has no SELECT on, and polling keeps it simple and cheap. Realtime broadcast is a possible later upgrade for sub-second updates.
- Preloads the next image before the cross-fade; keeps the last ~100 in memory; backs off on errors; shows a quiet "reconnecting" dot rather than an error screen.
- `navigator.wakeLock` where supported (iOS 16.4+, Chrome, Smart TV browsers vary — see risks).
- `noindex`; `/live` added to `BLOCKED_PREFIXES` in `src/analytics/analytics.js` (never tracked, like `/camera`); main bundle must not import it; absent from sitemap/robots/llms.

### 4.2 Organizer UI — `AdminEventManager.js` + `Gallery.js`
- "Live slideshow" panel on eligible event cards; on ineligible ones show a one-line "Included with The Whole Reel" (no dead button). No upgrade path for existing events (decision 8 Dec: later).
- Gallery: **Hide from slideshow** per photo (and an approval queue when `hold_new`).
- Copy for the link: warns "anyone with this link can see your event's photos on screen — use New link to stop it".

### 4.3 Upload pipeline — `uploadService.js`
- **The display variant is the heart of the egress budget.** Originals average ~4.5 MB; 600px thumbnails look soft on a projector. Add a ~1600px, quality ~0.8 JPEG (~300–500 KB) at `<storage_path>.display.jpg`, recorded in `photos.display_path`.
- Created **only when the event is eligible** (the client knows the tier), best-effort and after the main upload succeeds, so a failure never loses a photo. Guests on Taster/Gathering pay no extra cost.
- Trade-off to accept: one extra ~400 KB upload per photo on a guest's mobile data, done in the background.
- Photos without a variant (uploaded before this ships, or the variant failed): the owner's gallery backfills them, as it already does for thumbnails (`backfillThumbnail`); the feed falls back to the thumbnail (never the 4.5 MB original).
- **Everything that deletes a photo must also remove `display_path`**: `deletePhoto` (client), `purge-expired-events` (Edge Function), and the zip archive step. Missing one leaks storage; this is the most likely bug, so it gets explicit tests.

### 4.4 Pricing and copy (sync points)
- `pricingTiers.js`: add `liveSlideshow: true` for unlimited only; show it in the pricing cards, landing page and guides; `tier_has_slideshow()` (SQL) must match — add a test, like the existing price-sync checks.
- `CLAUDE.md`: add a "Live slideshow" section and the new sync point.
- Public copy must stay true: no claims beyond "appears within seconds".

## 5. Security and abuse (needs `reviewer-security`)

| Risk | Mitigation |
|---|---|
| Leaked/forwarded link | 256-bit token, revocable and re-issuable by the owner; link only exposes approved slideshow photos for that one event; fragment keeps it out of logs. |
| Tier bypass by calling the API | `enable_slideshow` **and** every `slideshow_feed` call check paid + tier in the database. |
| Guest approves their own photo | `slideshow_approved` forced by trigger on insert; no guest UPDATE policy. |
| Pointing `display_path` at someone else's file | CHECK constraint pins it to the row's own `storage_path`. |
| Offensive photo on a big screen | Hide is one tap; optional approval mode; hidden photos vanish from the next poll (≤ 6 s). Note: the bucket is public-read by exact path, so *hiding is not deleting* — use delete to remove a file. |
| Polling cost / scraping | One light query per screen every 6 s, limit 50 rows, token is unguessable; no listing endpoint. |
| Expired events | Feed stops at the event expiry; purge job removes files. |

## 6. Plan, order and effort

Per the agent order in `CLAUDE.md` (build → review → test), shipped in slices, each safe on its own:

1. **Backend** (`dev-backend`): SQL file, RPCs, trigger, constraint, SQL verify file; tests with fake clients. *~1–2 days.*
2. **Upload variant + cleanup** (`dev-frontend`/`dev-backend`): display variant, delete/purge/zip paths, backfill. *~1–2 days.*
3. **Display screen** (`dev-frontend`): `/live`, polling, preload, wake lock, overlay QR. *~2 days.*
4. **Organizer UI + moderation** (`dev-frontend`): panel, settings, hide/approve. *~1–2 days.*
5. **Pricing/copy + docs** and `reviewer-security`, `tester-regression`, `tester-ui` (iPhone profile for the admin; 1920×1080 for the display). *~1 day.*

Roughly **1–1.5 weeks** of build time end to end. Nothing is deployed or applied without your say-so.

## 7. Done when
- A Whole Reel event: enable → open link on a second device → upload from a phone → photo shows on the screen within ~10 s.
- A Taster/Gathering/Big Day event: cannot enable; calling `slideshow_feed` returns nothing even with a valid-looking token.
- Hide removes a photo from the screen within ~10 s; approval mode holds new photos until approved.
- New link kills the old one immediately.
- Delete / purge / archive leave no `.display.jpg` objects behind.
- Display variant totals are within budget: ~300 photos ≈ 0.1–0.15 GB per screen per full pass.
- No tests skipped or weakened; main bundle size unchanged (the screen is a lazy chunk).

## 8. Decisions (8 Dec 2026)

1. **Eligibility:** Whole Reel only for now (see 1.1). Revisit Big Day after the Whole Reel is rethought.
2. **Upgrading existing events:** not now.
3. **Approval mode:** off by default.
4. **Join overlay:** yes, designed to be unobtrusive (section 2).
5. **Taster/Gathering preview:** none.
6. **Guest names on screen:** never shown.

Still open: what else goes into the Whole Reel alongside the slideshow, and whether R999 is the right price (1.1).

## 9. Not in scope (v1)
Music, video, photo reactions/likes, multiple screens with different filters, printing, a public "view-only guest gallery" link.

## Appendix A. API contract (fixed; backend and frontend both build to this)

Eligibility everywhere: `tier_has_slideshow(tier)` = `tier = 'unlimited'`, and the event must be `is_paid`.

**Columns added to `photos`:**
- `display_path text` — CHECK `display_path IS NULL OR display_path = storage_path || '.display.jpg'`.
- `slideshow_approved boolean not null default true`.
- `slideshow_changed_at timestamptz not null default now()` — existing rows backfilled to `uploaded_at`. A BEFORE INSERT trigger sets `slideshow_approved := NOT hold_new` of the event's slideshow row (true if none) and `slideshow_changed_at := now()`. A BEFORE UPDATE trigger bumps `slideshow_changed_at := now()` whenever `slideshow_approved` changes. A guest can never set `slideshow_approved = true` on insert (trigger overrides) and has no UPDATE right on photos.

**`event_slideshows`** (RLS on, no policies, no grants): `event_id uuid pk -> events on delete cascade`, `token text not null unique` (64 hex), `hold_new boolean default false`, `seconds_per_photo int default 8 check in (5,8,12)`, `show_qr boolean default true`, `created_at`, `revoked_at timestamptz null`.

**RPCs** (`SECURITY DEFINER`, `set search_path = public`, `REVOKE ALL FROM PUBLIC`, then GRANT as stated):

| Function | Grant | Returns |
|---|---|---|
| `enable_slideshow(p_event_id uuid)` | authenticated | `text` (new token). Owner of the event, non-anonymous, `is_paid`, eligible, else raises. Creates the row or replaces the token and clears `revoked_at`. |
| `get_slideshow_settings(p_event_id uuid)` | authenticated | one row `(enabled boolean, token text, hold_new boolean, seconds_per_photo int, show_qr boolean)`; owner only; `enabled = row exists and revoked_at is null`; token NULL when not enabled. |
| `update_slideshow_settings(p_event_id uuid, p_hold_new boolean, p_seconds_per_photo int, p_show_qr boolean)` | authenticated | void; owner only. |
| `disable_slideshow(p_event_id uuid)` | authenticated | void; owner only; sets `revoked_at`. |
| `slideshow_info(p_token text)` | anon, authenticated | zero rows for any invalid/revoked/ineligible/unpaid/expired case, else one row `(event_id uuid, event_name text, seconds_per_photo int, show_qr boolean)`. |
| `slideshow_feed(p_token text, p_since timestamptz default null)` | anon, authenticated | rows `(photo_id uuid, display_path text, thumb_path text, changed_at timestamptz)` of **approved** photos, newest `slideshow_changed_at` first, max 300; if `p_since` is given, only rows with `slideshow_changed_at > p_since`. Same validity checks as `slideshow_info` on every call; zero rows if invalid. |
| `slideshow_ids(p_token text)` | anon, authenticated | `setof uuid`: ids of all approved photos (max 1000), for removal detection. Same validity checks. |

"Expired" = past the event's `expiry_date` (use the same field the purge job uses). Never return uploader names or storage_path (originals).

**Frontend behaviours**
- Route `/live`, token read from `window.location.hash` (`#t=<token>`), lazy chunk in `src/live/`.
- Polls `slideshow_feed(p_since = newest changed_at seen)` every 6 s and `slideshow_ids` every 10 s (drop removed ids; also re-checks `slideshow_info` so a revoked link reaches the screen within ~10 s). New photos play next, then the loop continues.
- Image URL = `getPublicPhotoUrl(display_path || thumb_path)`.
- Upload: for events with `tier === 'unlimited'` (and paid), after the main upload succeeds, best-effort create a 1600px/0.8 JPEG, upload to `<storage_path>.display.jpg`, then set `display_path` via UPDATE restricted to the owner... NOTE: guests cannot UPDATE photos, so the variant must be uploaded BEFORE the insert and `display_path` included in the INSERT (like `thumb_path`). If the variant fails, insert without it.
- Owner gallery: "Hide from slideshow" / "Show in slideshow" toggles `slideshow_approved` (owner already has full manage rights on their photos); approval queue when `hold_new`.
