import { supabase } from '../supabaseClient';
import {
  validateImage,
  getImageDimensions,
  normalizeImage,
} from '../utils/imageValidation';
import { checkRateLimit } from '../utils/rateLimiter';
import {
  createThumbnail,
  thumbPathFor,
  createDisplayVariant,
  displayPathFor,
} from '../utils/thumbnail';
import { tierHasLiveSlideshow } from './pricingTiers';
import { logError } from './errorLogger';
import { grantEventAccess } from './eventAccessService';

// Mobile networks (and the proxy in front of Storage) occasionally drop an
// upload with a 5xx — seen in production as a one-off "HTTP 520" that
// succeeded seconds later when the guest retried by hand. Retrying here
// saves the guest a failed photo. Only transient failures are retried:
// 4xx responses (RLS/payment/cap rejections, bad file) fail immediately.
const RETRY_DELAYS_MS = [800, 2000];

const isTransientStorageError = (error) => {
  const status = Number(error?.status ?? error?.statusCode ?? error?.originalError?.status);
  if (Number.isFinite(status) && status >= 500) return true;
  // No usable status = the request never completed (Safari: "Load failed",
  // Chrome: "Failed to fetch"), or a non-JSON 5xx body surfaced as "HTTP 5xx".
  return /failed to fetch|load failed|network|timed? ?out|HTTP 5\d\d/i.test(error?.message || '');
};

const isAlreadyExistsError = (error) =>
  String(error?.statusCode ?? error?.status) === '409' ||
  /already exists|duplicate/i.test(error?.message || '');

// `upload` is the single storage call. Because the storage path is unique
// per attempt-set (timestamp + random), a 409 on a retry means an earlier
// attempt actually landed and only its response was lost — that's success.
export const uploadWithRetry = async (upload, delays = RETRY_DELAYS_MS) => {
  let result = await upload();

  for (let attempt = 0; result.error && attempt < delays.length; attempt++) {
    if (!isTransientStorageError(result.error)) break;
    await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    result = await upload();
    if (result.error && isAlreadyExistsError(result.error)) {
      return { data: result.data, error: null };
    }
  }

  return result;
};

// Marks failures that retrying can never fix (e.g. the phone has discarded
// the photo's bytes), so the camera screen stops re-queuing them forever.
const permanentError = (message) => {
  const error = new Error(message);
  error.permanent = true;
  return error;
};

// Copies the photo's bytes into memory *now*. On iOS Safari and some Android
// browsers a picked/captured File is only a handle to a temp file; once the
// tab has been backgrounded the handle can go stale and silently upload as
// zero bytes ("No content provided") or fail to read at all ("Failed to read
// file"). Seen in production at the first wedding: the same few photos were
// re-sent for hours, always failing. Snapshotting up front turns that into
// one clear, final error instead of an endless retry loop.
const readBytes = (file) =>
  typeof file.arrayBuffer === 'function'
    ? file.arrayBuffer()
    : new Promise((resolve, reject) => {
        // Older Safari (< 14) has no Blob.arrayBuffer().
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(file);
      });

export const snapshotFile = async (file) => {
  let buffer;
  try {
    buffer = await readBytes(file);
  } catch {
    throw permanentError(
      'This photo is no longer available on your device. Please take it again.'
    );
  }
  if (!buffer || buffer.byteLength === 0) {
    throw permanentError(
      'This photo is no longer available on your device. Please take it again.'
    );
  }
  return new File([buffer], file.name, {
    type: file.type,
    lastModified: file.lastModified,
  });
};

// Storage/DB writes only pass RLS for a signed-in user. If this tab lost its
// session (seen in production: iPhones whose guest session was missing, so
// uploads went out as `anon` and every one failed with "new row violates
// row-level security policy"), quietly start a fresh guest session and
// re-join the event rather than failing the photo. Returns the user id that
// must own the upload.
export const ensureUploadSession = async (eventId, userId) => {
  const {
    data: { session },
  } = await supabase.auth.getSession();

  let activeId = session?.user?.id;

  if (!activeId) {
    const { data, error } = await supabase.auth.signInAnonymously();
    if (error || !data?.user) {
      throw new Error(
        'Your session expired and could not be restored. Please reload the page.'
      );
    }
    activeId = data.user.id;
    logError('uploadImage:sessionRecovered', new Error('No session at upload; started a new guest session'), {
      eventId,
      userId,
      severity: 'warning',
    });
  }

  if (activeId !== userId) {
    await grantEventAccess(eventId, activeId, 'upload');
  }

  return activeId;
};

export const uploadImage = async (
  file,
  eventId,
  requestedUserId,
  onProgress = null,
  uploaderName = null
) => {
  // Tracks which step we were on so a failure log says exactly where it
  // broke (cap check vs. storage upload vs. DB insert), not just "it failed".
  let stage = 'validate';
  let userId = requestedUserId;

  try {
    checkRateLimit();

    // Read the bytes first, while the browser still has them (see snapshotFile).
    stage = 'snapshot';
    file = await snapshotFile(file);

    stage = 'validate';
    const validationErrors = validateImage(file);
    if (validationErrors.length > 0) {
      throw new Error(validationErrors.join(', '));
    }

    stage = 'session';
    userId = await ensureUploadSession(eventId, requestedUserId);

    // Fail fast with a friendly message if this guest is already at their
    // event's per-guest photo limit — the real enforcement is a DB trigger
    // (can't be bypassed), this just avoids wasting a storage upload on a
    // photo that would get rejected anyway.
    stage = 'check_payment_and_photo_cap';
    const { data: event, error: eventError } = await supabase
      .from('events')
      .select('photo_cap_per_guest, is_paid, payment_status, created_by, tier')
      .eq('id', eventId)
      .single();

    if (eventError) throw eventError;

    // Fail fast with a friendly message if the host hasn't finished paying
    // for this event yet — the real enforcement is the
    // enforce_event_paid_for_upload DB trigger (can't be bypassed), this
    // just avoids wasting a storage upload on a photo that would get
    // rejected anyway. The event's own creator is exempt.
    if (
      event &&
      event.payment_status !== 'free' &&
      event.payment_status !== 'completed' &&
      event.created_by !== userId
    ) {
      throw new Error(
        "This event isn't ready for uploads yet — the host still needs to complete payment."
      );
    }

    if (event?.photo_cap_per_guest != null) {
      const { count, error: countError } = await supabase
        .from('photos')
        .select('id', { count: 'exact', head: true })
        .eq('event_id', eventId)
        .eq('uploaded_by', userId);

      if (countError) throw countError;

      if (count >= event.photo_cap_per_guest) {
        throw new Error(
          `You've reached the ${event.photo_cap_per_guest}-photo limit for this event.`
        );
      }
    }

    stage = 'normalize';
    let uploadFile;
    try {
      uploadFile = await normalizeImage(file);
    } catch (normalizeError) {
      // normalizeImage only touches HEIC/HEIF files (see imageValidation.js)
      // — but that canvas encode can still fail outright, or silently hand
      // back an empty result under memory pressure, a real observed
      // failure mode on mobile when several photos process at once. `file`
      // already passed validateImage() above, so it's known-good; fall
      // back to uploading it unmodified (as HEIC) rather than losing the
      // photo to a conversion-only bug. Logged so a spike in this is
      // visible without needing to reproduce it on a device.
      logError('uploadImage:normalizeFallback', normalizeError, { eventId, userId });
      uploadFile = file;
    }

    if (!uploadFile || uploadFile.size === 0) {
      // Belt-and-braces: should be unreachable (validateImage already
      // rejects an empty `file`, and the fallback above only ever uses
      // `file`), but never let a zero-byte body reach Supabase Storage —
      // its "No content provided" response is meaningless to a guest.
      throw new Error("This photo couldn't be processed. Please retake it and try again.");
    }

    const { width, height } = await getImageDimensions(uploadFile);

    // The original filename comes straight from the client and can contain
    // anything (slashes, unicode, control characters) — never build a
    // storage path out of it unsanitized.
    const safeName = uploadFile.name
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .slice(-100) || 'photo.jpg';
    const fileName = `${Date.now()}_${Math.random().toString(36).substr(2, 9)}_${safeName}`;
    const storagePath = `${eventId}/${fileName}`;

    stage = 'storage_upload';
    const { data, error: uploadError } = await uploadWithRetry(() =>
      supabase.storage.from('event-photos').upload(storagePath, uploadFile, {
        // Unique per-upload path that is never overwritten, so browsers can
        // safely keep it for a while instead of re-downloading on every view.
        cacheControl: '604800',
        upsert: false,
      })
    );

    if (uploadError) throw uploadError;

    // A small thumbnail for the gallery grid (see utils/thumbnail.js). Strictly
    // best-effort: the photo itself is already stored, so any failure here
    // just means this photo has no thumbnail and the grid falls back to the
    // original. It must never fail the guest's upload.
    stage = 'thumbnail';
    let thumbPath = null;
    try {
      const thumbBlob = await createThumbnail(uploadFile);
      const candidate = thumbPathFor(storagePath);
      const { error: thumbError } = await uploadWithRetry(() =>
        supabase.storage.from('event-photos').upload(candidate, thumbBlob, {
          cacheControl: '31536000',
          contentType: 'image/jpeg',
          upsert: false,
        })
      );
      if (thumbError) throw thumbError;
      thumbPath = candidate;
    } catch (thumbErr) {
      logError('uploadImage:thumbnail', thumbErr, { eventId, userId });
    }

    // Live slideshow variant (~1600px), only for events that include the
    // slideshow (tier read above, so no extra round trip). It must be uploaded
    // BEFORE the insert and named in it: guests cannot UPDATE photos, so there
    // is no "set display_path afterwards". Best-effort like the thumbnail: on
    // any failure the photo is inserted without it and the feed falls back to
    // the thumbnail. Other tiers skip this entirely.
    let displayPath = null;
    if (event?.is_paid === true && tierHasLiveSlideshow(event.tier)) {
      stage = 'display_variant';
      try {
        const displayBlob = await createDisplayVariant(uploadFile);
        const candidate = displayPathFor(storagePath);
        const { error: displayError } = await uploadWithRetry(() =>
          supabase.storage.from('event-photos').upload(candidate, displayBlob, {
            cacheControl: '31536000',
            contentType: 'image/jpeg',
            upsert: false,
          })
        );
        if (displayError) throw displayError;
        displayPath = candidate;
      } catch (displayErr) {
        logError('uploadImage:displayVariant', displayErr, { eventId, userId });
      }
    }

    stage = 'db_insert';
    const { error: dbError } = await supabase.from('photos').insert({
      event_id: eventId,
      uploaded_by: userId,
      storage_path: storagePath,
      file_name: uploadFile.name,
      file_size: uploadFile.size,
      mime_type: uploadFile.type,
      width,
      height,
      uploader_name: uploaderName,
      thumb_path: thumbPath,
      ...(displayPath ? { display_path: displayPath } : {}),
    });

    if (dbError) {
      await supabase.storage
        .from('event-photos')
        .remove([storagePath, thumbPath, displayPath].filter(Boolean));

      throw dbError;
    }

    return {
      success: true,
      data: data,
      message: 'Image uploaded successfully',
    };
  } catch (error) {
    console.error('Upload failed:', error);
    logError('uploadImage', error, { stage, eventId, userId });
    return {
      success: false,
      error: error.message,
      permanent: error.permanent === true,
    };
  }
};

export const getEventPhotos = async (eventId, limit = 50, offset = 0) => {
  try {
    const { data, error } = await supabase
      .from('photos')
      .select('*')
      .eq('event_id', eventId)
      .order('uploaded_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (error) throw error;

    return {
      success: true,
      data: data || [],
    };
  } catch (error) {
    console.error('Failed to fetch photos:', error);
    return {
      success: false,
      error: error.message,
    };
  }
};

export const deletePhoto = async (photoId, storagePath, thumbPath = null, displayPath = null) => {
  try {
    const { error: storageError } = await supabase.storage
      .from('event-photos')
      .remove([storagePath, thumbPath, displayPath].filter(Boolean));

    if (storageError) throw storageError;

    const { error: dbError } = await supabase
      .from('photos')
      .delete()
      .eq('id', photoId);

    if (dbError) throw dbError;

    return {
      success: true,
      message: 'Photo deleted successfully',
    };
  } catch (error) {
    console.error('Delete failed:', error);
    return {
      success: false,
      error: error.message,
    };
  }
};

// Photos uploaded before thumbnails existed have thumb_path = NULL. The event
// owner's gallery calls this once per such photo: it downloads the original a
// single time, uploads a thumbnail, and records it (the owner's RLS policy on
// photos allows the update; the DB CHECK pins the path to this photo). Returns
// the thumbnail's storage path, or null if anything failed (retried next visit).
export const backfillThumbnail = async (photoId, storagePath) => {
  try {
    const url = getPublicPhotoUrl(storagePath);
    if (!url) return null;

    const response = await fetch(url);
    if (!response.ok) throw new Error(`Original not readable (${response.status})`);

    const thumbBlob = await createThumbnail(await response.blob());
    const thumbPath = thumbPathFor(storagePath);

    const { error: uploadError } = await uploadWithRetry(() =>
      supabase.storage.from('event-photos').upload(thumbPath, thumbBlob, {
        cacheControl: '31536000',
        contentType: 'image/jpeg',
        upsert: false,
      })
    );
    // 409 = a previous run already stored it; just record it below.
    if (uploadError && !isAlreadyExistsError(uploadError)) throw uploadError;

    const { error: dbError } = await supabase
      .from('photos')
      .update({ thumb_path: thumbPath })
      .eq('id', photoId)
      .is('thumb_path', null);
    if (dbError) throw dbError;

    return thumbPath;
  } catch (error) {
    logError('backfillThumbnail', error, { photoId });
    return null;
  }
};

export const getPublicPhotoUrl = (storagePath) => {
  const { data } = supabase.storage
    .from('event-photos')
    .getPublicUrl(storagePath);

  return data?.publicUrl || null;
};
