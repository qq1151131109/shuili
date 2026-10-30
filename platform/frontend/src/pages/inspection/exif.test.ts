import { describe, expect, it } from 'vitest';

import { bytesToJpegDataUrl, dataUrlToBytes, extractExifSegment, injectExifSegment } from './exif';

/** 造一个只含 APP1 段的假 JPEG：SOI + APP1 + EOI。 */
function jpegWithExif(payload = 'test-payload'): Uint8Array {
  const body = new TextEncoder().encode(`Exif\0\0${payload}`);
  const length = body.length + 2;
  const bytes = new Uint8Array(2 + 2 + length + 2);
  bytes.set([0xff, 0xd8], 0);
  bytes.set([0xff, 0xe1, (length >> 8) & 0xff, length & 0xff], 2);
  bytes.set(body, 6);
  bytes.set([0xff, 0xd9], 6 + body.length);
  return bytes;
}

/** 造一个没有 EXIF 的假 JPEG：SOI + APP0(JFIF) + EOI。 */
function jpegWithoutExif(): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xd9]);
}

describe('extractExifSegment', () => {
  it('取出 APP1 段，长度包含标记与长度字段', () => {
    const source = jpegWithExif();
    const segment = extractExifSegment(source);
    expect(segment).not.toBeNull();
    expect(segment?.[0]).toBe(0xff);
    expect(segment?.[1]).toBe(0xe1);
    // 源文件是 SOI + APP1 + EOI，取回的段不含两头的 SOI/EOI
    expect(segment?.length).toBe(source.length - 4);
  });

  it('没有 EXIF 的 JPEG 返回 null', () => {
    expect(extractExifSegment(jpegWithoutExif())).toBeNull();
  });

  it('非 JPEG（PNG 头）返回 null', () => {
    expect(extractExifSegment(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBeNull();
  });

  it('截断的段不会越界读取', () => {
    const source = jpegWithExif().slice(0, 8);
    expect(extractExifSegment(source)).toBeNull();
  });
});

describe('injectExifSegment', () => {
  it('插到 SOI 之后，且能再被完整取回', () => {
    const segment = extractExifSegment(jpegWithExif())!;
    const target = jpegWithoutExif();
    const merged = injectExifSegment(target, segment);
    expect(merged.length).toBe(target.length + segment.length);
    expect([...merged.slice(0, 2)]).toEqual([0xff, 0xd8]);
    expect([...merged.slice(2, 4)]).toEqual([0xff, 0xe1]);
    expect([...extractExifSegment(merged)!]).toEqual([...segment]);
  });

  it('没有 EXIF 段时原样返回', () => {
    const target = jpegWithoutExif();
    expect(injectExifSegment(target, null)).toBe(target);
  });

  it('目标不是 JPEG 时不写入', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const segment = extractExifSegment(jpegWithExif())!;
    expect(injectExifSegment(png, segment)).toBe(png);
  });
});

describe('data URL 往返', () => {
  it('字节与 data URL 互转后一致', () => {
    const original = jpegWithExif('round-trip');
    const restored = dataUrlToBytes(bytesToJpegDataUrl(original));
    expect([...restored]).toEqual([...original]);
  });

  it('非法 data URL 返回空字节而不是抛错', () => {
    expect(dataUrlToBytes('not-a-data-url').length).toBe(0);
  });
});
