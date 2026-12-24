import { createHash } from 'node:crypto';
import { verifyEvent } from 'nostr-tools/pure';

export const AUTH_KIND = 27235;
export const UPLOAD_URL = 'https://z2wavnt1bj.execute-api.us-west-2.amazonaws.com/prod/upload';
// Lambda accepts 6 MB requests, and base64 adds a third
export const MAX_BYTES = 4.4 * 1000 * 1000;
export const MAX_AUTH_AGE_SECONDS = 10 * 60;
// Nostr keys are free to create, so the overall limits are what cap the cost
export const DAILY_LIMITS = { filesPerUser: 30, files: 500, bytes: 1000 * 1000 * 1000 };

class UploadError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

/** Identifies the file from its contents, because the client's claimed type can't be trusted. */
export function detectType(data) {
  const ascii = (start, end) => data.toString('latin1', start, end);
  if (data.length < 12) return null;
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return { ext: 'jpeg', mime: 'image/jpeg' };
  if (ascii(0, 8) === '\x89PNG\r\n\x1a\n') return { ext: 'png', mime: 'image/png' };
  if (/^GIF8[79]a/.test(ascii(0, 6))) return { ext: 'gif', mime: 'image/gif' };
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
  if (ascii(0, 4) === '\x1a\x45\xdf\xa3') return { ext: 'webm', mime: 'video/webm' };
  if (ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12);
    if (brand === 'avif') return { ext: 'avif', mime: 'image/avif' };
    if (brand === 'qt  ') return { ext: 'mov', mime: 'video/quicktime' };
    if (/^(iso|mp4|avc1|M4V|dash|MSNV|3gp)/.test(brand)) return { ext: 'mp4', mime: 'video/mp4' };
  }
  return null;
}

/** Checks a NIP-98 style event. Its payload tag is the SHA-256 of the file. */
function checkAuth(auth, fileHash, now) {
  const wellFormed = auth && typeof auth === 'object' && Array.isArray(auth.tags) && auth.tags.every(Array.isArray);
  if (!wellFormed) throw new UploadError(401, 'Sign in to upload files');
  const tag = name => auth.tags.find(t => t[0] === name)?.[1];
  if (auth.kind !== AUTH_KIND || tag('u') !== UPLOAD_URL || tag('method') !== 'POST' || tag('payload') !== fileHash) {
    throw new UploadError(401, 'The upload signature does not match this file');
  }
  if (!(Math.abs(now - auth.created_at) <= MAX_AUTH_AGE_SECONDS)) {
    throw new UploadError(401, "The upload signature has expired. Check your device's clock");
  }
  let valid = false;
  try {
    // Copy only the signed fields, so nothing in the request can mark itself as verified
    const { id, pubkey, created_at, kind, tags, content, sig } = auth;
    valid = verifyEvent({ id, pubkey, created_at, kind, tags, content, sig });
  } catch { /* malformed event */ }
  if (!valid) throw new UploadError(401, 'The upload signature is not valid');
}

/**
 * `storage.list(prefix)` returns [{ key, size }] and `storage.put(key, data, mime)`
 * stores a file and returns its URL.
 */
export function createHandler(storage, clock = () => Date.now()) {
  return async event => {
    try {
      const file = event?.file;
      if (typeof file !== 'string' || !file) throw new UploadError(400, 'No file was sent');
      if (file.length > Math.ceil(MAX_BYTES / 3) * 4) throw new UploadError(413, 'Files can be up to 4.4 MB');

      const data = Buffer.from(file, 'base64');
      const type = detectType(data);
      if (!type) throw new UploadError(415, 'Only images and videos can be uploaded');

      const now = clock();
      const hash = createHash('sha256').update(data).digest('hex');
      checkAuth(event.auth, hash, Math.floor(now / 1000));

      const prefix = `u/${new Date(now).toISOString().slice(0, 10)}/`;
      const user = event.auth.pubkey.slice(0, 32);
      const key = `${prefix}${user}-${hash.slice(0, 32)}.${type.ext}`;
      const today = await storage.list(prefix);
      // Uploading the same file again replaces it, so it doesn't use up any quota
      if (!today.some(item => item.key === key)) {
        const usedBytes = today.reduce((total, item) => total + item.size, 0);
        if (today.filter(item => item.key.startsWith(prefix + user)).length >= DAILY_LIMITS.filesPerUser) {
          throw new UploadError(429, "You've reached today's upload limit");
        }
        if (today.length >= DAILY_LIMITS.files || usedBytes + data.length > DAILY_LIMITS.bytes) {
          throw new UploadError(429, 'Uploads are full for today. Please try again tomorrow');
        }
      }

      const url = await storage.put(key, data, type.mime);
      return { statusCode: 200, body: JSON.stringify({ url }) };
    } catch (error) {
      if (error instanceof UploadError) {
        console.log('Rejected upload:', error.statusCode, error.message);
        return { statusCode: error.statusCode, body: JSON.stringify({ error: error.message }) };
      }
      console.error(error);
      return { statusCode: 500, body: JSON.stringify({ error: 'Failed to upload file' }) };
    }
  };
}
