/**
 * JPEG 的 APP1（Exif）段搬运工具。
 *
 * 巡检照片在离线队列里超过 800 KB 会用 canvas 压缩，canvas 不保留任何元数据，
 * 「照片拍摄时间与填报时间偏离」「GPS 与点位距离」这些防作弊判断就全废了。
 * 这里在压缩前后把原始 APP1 段搬过去，画质降了但证据链不断。
 */

/** 从 JPEG 字节里取出 APP1（Exif）段；不是 JPEG 或没有 EXIF 时返回 null。 */
export function extractExifSegment(bytes: Uint8Array): Uint8Array | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1];
    // 无载荷标记：SOI、TEM、RST0-RST7 只占两个字节
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    // 到图像数据或文件尾还没找到 APP1，说明本来就没有
    if (marker === 0xda || marker === 0xd9) return null;
    const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (length < 2 || offset + 2 + length > bytes.length) return null;
    const isExif =
      marker === 0xe1 &&
      length >= 8 &&
      bytes[offset + 4] === 0x45 && // E
      bytes[offset + 5] === 0x78 && // x
      bytes[offset + 6] === 0x69 && // i
      bytes[offset + 7] === 0x66; // f
    if (isExif) return bytes.slice(offset, offset + 2 + length);
    offset += 2 + length;
  }
  return null;
}

/** 把 APP1 段插到新 JPEG 的 SOI 之后；segment 为空或目标不是 JPEG 时原样返回。 */
export function injectExifSegment(jpeg: Uint8Array, segment: Uint8Array | null): Uint8Array {
  if (!segment || segment.length < 4) return jpeg;
  if (jpeg.length < 2 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return jpeg;
  const out = new Uint8Array(jpeg.length + segment.length);
  out.set(jpeg.subarray(0, 2), 0);
  out.set(segment, 2);
  out.set(jpeg.subarray(2), 2 + segment.length);
  return out;
}

/** data URL（base64）→ 字节；格式不对返回空数组。 */
export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(',')[1] || '';
  if (!base64) return new Uint8Array(0);
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return new Uint8Array(0);
  }
}

/** 字节 → JPEG data URL；分块拼字符串，避免大图时一次性展开爆栈。 */
export function bytesToJpegDataUrl(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = '';
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return `data:image/jpeg;base64,${btoa(binary)}`;
}
