/**
 * Photos and videos carry hidden details, such as where they were taken and with what.
 * These take them out without compressing the picture again.
 */

const ascii = (data: Uint8Array, start: number, end: number) => String.fromCharCode(...data.subarray(start, end));
const viewOf = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset, data.byteLength);

function join(parts: Uint8Array[]): Uint8Array {
  const joined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    joined.set(part, at);
    at += part.length;
  }
  return joined;
}

/** Which way up the picture goes, from 1 to 8. Phones often store photos sideways and rely on this. */
function readOrientation(tiff: Uint8Array): number {
  try {
    const view = viewOf(tiff);
    const little = ascii(tiff, 0, 2) === 'II';
    const directory = view.getUint32(4, little);
    const count = view.getUint16(directory, little);
    for (let i = 0; i < count; i++) {
      const entry = directory + 2 + i * 12;
      if (view.getUint16(entry, little) !== 0x0112) continue;
      const orientation = view.getUint16(entry + 8, little);
      return orientation >= 1 && orientation <= 8 ? orientation : 1;
    }
  } catch { /* damaged, so nothing worth keeping */ }
  return 1;
}

/** A JPEG segment that says which way up the picture goes and nothing else. */
const orientationSegment = (orientation: number) => new Uint8Array([
  0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0,
  0x4d, 0x4d, 0, 42, 0, 0, 0, 8,
  0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0,
  0, 0, 0, 0
]);

export function cleanJpeg(data: Uint8Array): Uint8Array {
  const parts = [data.subarray(0, 2)];
  let at = 2;
  let oriented = false;
  while (at < data.length) {
    if (data[at] !== 0xff) throw new Error('Damaged JPEG');
    const marker = data[at + 1];
    if (marker === 0xff) { at++; continue; }
    if (marker === 0xd9) {
      // Phones add extra pictures and video clips after the end, with details of their own
      parts.push(data.subarray(at, at + 2));
      return join(parts);
    }
    const length = (data[at + 2] << 8) | data[at + 3];
    let end = at + 2 + length;
    if (!(length >= 2) || end > data.length) throw new Error('Damaged JPEG');

    if (marker === 0xda) {
      // The picture itself, up to the next marker
      while (end < data.length && !(data[end] === 0xff && data[end + 1] !== 0 && data[end + 1] !== 0xff && !(data[end + 1] >= 0xd0 && data[end + 1] <= 0xd7))) end++;
      parts.push(data.subarray(at, end));
    } else if (marker === 0xe1 && ascii(data, at + 4, at + 10) === 'Exif\0\0') {
      const orientation = readOrientation(data.subarray(at + 10, end));
      if (!oriented && orientation > 1) parts.push(orientationSegment(orientation));
      oriented = true;
    } else {
      const isApp = marker >= 0xe0 && marker <= 0xef;
      // These say how to show the colours
      const neededApp = (marker === 0xe0 && ascii(data, at + 4, at + 8) === 'JFIF')
        || (marker === 0xe2 && ascii(data, at + 4, at + 15) === 'ICC_PROFILE')
        || (marker === 0xee && ascii(data, at + 4, at + 9) === 'Adobe');
      const isComment = marker === 0xfe;
      if (!isComment && (!isApp || neededApp)) parts.push(data.subarray(at, end));
    }
    at = end;
  }
  return join(parts);
}

const PNG_DETAILS = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);

export function cleanPng(data: Uint8Array): Uint8Array {
  const view = viewOf(data);
  const parts = [data.subarray(0, 8)];
  let at = 8;
  while (at + 12 <= data.length) {
    const end = at + 12 + view.getUint32(at);
    if (end > data.length) throw new Error('Damaged PNG');
    const type = ascii(data, at + 4, at + 8);
    if (!PNG_DETAILS.has(type)) parts.push(data.subarray(at, end));
    if (type === 'IEND') return join(parts);
    at = end;
  }
  throw new Error('Damaged PNG');
}

export function cleanWebp(data: Uint8Array): Uint8Array {
  const view = viewOf(data);
  const parts = [data.slice(0, 12)];
  const fileEnd = Math.min(data.length, 8 + view.getUint32(4, true));
  let at = 12;
  while (at + 8 <= fileEnd) {
    const size = view.getUint32(at + 4, true);
    if (at + 8 + size > data.length) throw new Error('Damaged WebP');
    const end = Math.min(at + 8 + size + (size % 2), data.length);
    const type = ascii(data, at, at + 4);
    if (type !== 'EXIF' && type !== 'XMP ') {
      const chunk = data.slice(at, end);
      // This lists which extras follow
      if (type === 'VP8X') chunk[8] &= ~(0x08 | 0x04);
      parts.push(chunk);
    }
    at = end;
  }
  const cleaned = join(parts);
  viewOf(cleaned).setUint32(4, cleaned.length - 8, true);
  return cleaned;
}

interface Box { type: string; start: number; body: number; end: number }

function boxes(data: Uint8Array, start: number, end: number): Box[] {
  const view = viewOf(data);
  const found: Box[] = [];
  let at = start;
  while (at + 8 <= end) {
    let size = view.getUint32(at);
    let header = 8;
    if (size === 1) {
      size = Number(view.getBigUint64(at + 8));
      header = 16;
    } else if (size === 0) {
      size = end - at;
    }
    if (size < header || at + size > end) throw new Error('Damaged video');
    found.push({ type: ascii(data, at + 4, at + 8), start: at, body: at + header, end: at + size });
    at += size;
  }
  return found;
}

/** Blanks everything a track recorded, such as a camera's location log, which is kept among the pictures. */
function blankSamples(data: Uint8Array, table: Box[]) {
  const view = viewOf(data);
  const find = (type: string) => table.find(box => box.type === type);
  const sizes = find('stsz');
  const chunks = find('stsc');
  const offsets = find('stco') ?? find('co64');
  if (!sizes || !chunks || !offsets) throw new Error('Unknown kind of track');
  const sameSize = view.getUint32(sizes.body + 4);
  const sampleCount = view.getUint32(sizes.body + 8);
  const runs = view.getUint32(chunks.body + 4);
  const chunkCount = view.getUint32(offsets.body + 4);
  let sample = 0;
  let run = 0;
  for (let chunk = 0; chunk < chunkCount; chunk++) {
    while (run + 1 < runs && view.getUint32(chunks.body + 8 + (run + 1) * 12) <= chunk + 1) run++;
    let at = offsets.type === 'co64' ? Number(view.getBigUint64(offsets.body + 8 + chunk * 8)) : view.getUint32(offsets.body + 8 + chunk * 4);
    const perChunk = view.getUint32(chunks.body + 8 + run * 12 + 4);
    for (let i = 0; i < perChunk && sample < sampleCount; i++, sample++) {
      const size = sameSize || view.getUint32(sizes.body + 12 + sample * 4);
      data.fill(0, at, at + size);
      at += size;
    }
  }
}

const VIDEO_DETAILS = new Set(['udta', 'meta', 'uuid']);

/** Blanks details where they are, because moving anything would break the video's index. */
export function cleanVideo(original: Uint8Array): Uint8Array {
  const data = original.slice();
  const blank = ({ start, body, end }: Box) => {
    data.set([0x66, 0x72, 0x65, 0x65], start + 4); // "free", meaning unused space
    data.fill(0, body, end);
  };
  const inside = (parent: Box | undefined, type: string) => parent && boxes(data, parent.body, parent.end).find(box => box.type === type);

  for (const top of boxes(data, 0, data.length)) {
    if (VIDEO_DETAILS.has(top.type)) blank(top);
    if (top.type !== 'moov') continue;
    for (const box of boxes(data, top.body, top.end)) {
      if (VIDEO_DETAILS.has(box.type)) blank(box);
      if (box.type !== 'trak') continue;
      const media = inside(box, 'mdia');
      const handler = inside(media, 'hdlr');
      if (handler && ascii(data, handler.body + 8, handler.body + 12) === 'meta') {
        const table = inside(inside(media, 'minf'), 'stbl');
        if (table) blankSamples(data, boxes(data, table.body, table.end));
        blank(box);
        continue;
      }
      boxes(data, box.body, box.end).filter(({ type }) => VIDEO_DETAILS.has(type)).forEach(blank);
    }
  }
  return data;
}

/** Draws the picture afresh, which leaves everything else behind. */
async function redraw(file: Blob): Promise<Blob> {
  const picture = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = picture.width;
  canvas.height = picture.height;
  canvas.getContext('2d')!.drawImage(picture, 0, 0);
  picture.close();
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("Couldn't redraw the picture")), 'image/webp', 0.92);
  });
}

/** Throws if the details can't be removed. GIF and WebM files don't come from cameras, so they're left as they are. */
export async function removeHiddenDetails(file: File): Promise<File> {
  const data = new Uint8Array(await file.arrayBuffer());
  const asFile = (content: BlobPart, type = file.type) => new File([content], file.name, { type });
  if (ascii(data, 4, 8) === 'ftyp' && !/^(avif|avis|hei|hev|mif)/.test(ascii(data, 8, 12))) return asFile(cleanVideo(data));

  const clean = data[0] === 0xff && data[1] === 0xd8 ? cleanJpeg
    : ascii(data, 0, 4) === '\x89PNG' ? cleanPng
      : ascii(data, 0, 4) === 'RIFF' && ascii(data, 8, 12) === 'WEBP' ? cleanWebp
        : null;
  if (clean) {
    try {
      return asFile(clean(data));
    } catch (error) {
      console.warn('Redrawing a picture that could not be read:', error);
    }
  } else if (ascii(data, 4, 8) !== 'ftyp') {
    return file;
  }
  const redrawn = await redraw(file);
  return asFile(redrawn, redrawn.type);
}
