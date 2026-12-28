import { describe, expect, test } from 'vitest';
import { cleanJpeg, cleanPng, cleanVideo, cleanWebp, removeHiddenDetails } from './mediaPrivacy';

const text = (value: string) => [...value].map(letter => letter.charCodeAt(0));
const bytes = (...parts: (number | number[])[]) => new Uint8Array(parts.flat());
const has = (data: Uint8Array, value: string) => String.fromCharCode(...data).includes(value);
const be32 = (n: number) => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];

const segment = (marker: number, body: number[]) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
const exif = (orientation: number) => segment(0xe1, [
  ...text('Exif\0\0MM'), 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0, ...text('GPS SECRET')
]);
const picture = [...segment(0xda, [1, 2]), 10, 0xff, 0, 20, 0xff, 0xd9];

describe('JPEG', () => {
  test('loses its details but stays the right way up', () => {
    const cleaned = cleanJpeg(bytes(0xff, 0xd8, segment(0xe0, text('JFIF\0')), exif(6), segment(0xfe, text('SECRET')), picture));
    expect(has(cleaned, 'SECRET')).toBe(false);
    expect(has(cleaned, 'JFIF')).toBe(true);
    const at = String.fromCharCode(...cleaned).indexOf('Exif');
    expect(cleaned[at + 6 + 19]).toBe(6);
    expect([...cleaned.slice(-picture.length)]).toEqual(picture);
  });
  test('loses whatever comes after the picture', () => {
    expect(has(cleanJpeg(bytes(0xff, 0xd8, picture, text('SECRET video'))), 'SECRET')).toBe(false);
  });
  test('is refused if damaged', () => {
    expect(() => cleanJpeg(bytes(0xff, 0xd8, 1, 2, 3))).toThrow();
    expect(() => cleanJpeg(bytes(0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 1))).toThrow();
  });
});

test('PNG loses its details', () => {
  const chunk = (type: string, body: number[]) => [...be32(body.length), ...text(type), ...body, 0, 0, 0, 0];
  const cleaned = cleanPng(bytes(0x89, text('PNG\r\n\x1a\n'), chunk('IHDR', [1]), chunk('tEXt', text('SECRET')), chunk('eXIf', text('SECRET')), chunk('IDAT', [9]), chunk('IEND', []), text('SECRET')));
  expect(has(cleaned, 'SECRET')).toBe(false);
  expect(has(cleaned, 'IHDR') && has(cleaned, 'IDAT') && has(cleaned, 'IEND')).toBe(true);
});

test('WebP loses its details, and no longer says it has them', () => {
  const chunk = (type: string, body: number[]) => [...text(type), body.length, 0, 0, 0, ...body];
  const chunks = [...chunk('VP8X', [0x2c, 0, 0, 0, 0, 0, 0, 0, 0, 0]), ...chunk('VP8 ', [1, 2]), ...chunk('EXIF', text('SECRET')), ...chunk('XMP ', text('SECRET'))];
  const cleaned = cleanWebp(bytes(text('RIFF'), chunks.length + 4, 0, 0, 0, text('WEBP'), chunks));
  expect(has(cleaned, 'SECRET')).toBe(false);
  expect(cleaned[20]).toBe(0x20);
  expect(cleaned[4]).toBe(cleaned.length - 8);
});

describe('video', () => {
  const box = (type: string, body: number[]) => [...be32(body.length + 8), ...text(type), ...body];
  test('loses its details without anything moving', () => {
    const video = bytes(box('ftyp', text('isom')), box('moov', [...box('mvhd', [1]), ...box('udta', text('+27.5-082.5')), ...box('trak', [...box('tkhd', [2]), ...box('meta', text('SECRET'))])]), box('mdat', [7, 7]));
    const cleaned = cleanVideo(video);
    expect(cleaned.length).toBe(video.length);
    expect(has(cleaned, '+27.5') || has(cleaned, 'SECRET')).toBe(false);
    expect(has(cleaned, 'mvhd') && has(cleaned, 'tkhd')).toBe(true);
  });
  test('loses a location log kept among the pictures', () => {
    const build = (offset: number) => {
      const table = [
        ...box('stsz', [...be32(0), ...be32(0), ...be32(2), ...be32(3), ...be32(3)]),
        ...box('stsc', [...be32(0), ...be32(1), ...be32(1), ...be32(2), ...be32(1)]),
        ...box('stco', [...be32(0), ...be32(1), ...be32(offset)])
      ];
      const media = [...box('hdlr', [...be32(0), ...be32(0), ...text('meta')]), ...box('minf', box('stbl', table))];
      return bytes(box('ftyp', text('isom')), box('moov', box('trak', box('mdia', media))), box('mdat', text('PICGPSLOGPIC')));
    };
    const at = build(0).length - 9;
    expect(String.fromCharCode(...cleanVideo(build(at)).slice(-12))).toBe('PIC\0\0\0\0\0\0PIC');
  });
});

test('files that cannot be cleaned are refused', async () => {
  await expect(removeHiddenDetails(new File([bytes(0xff, 0xd8, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10)], 'a.jpg'))).rejects.toThrow();
});
