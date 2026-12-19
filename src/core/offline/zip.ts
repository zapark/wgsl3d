import { crc32 } from './png';

export interface ZipEntry {
  /** Path inside the archive; forward slashes recommended. UTF-8 names are supported. */
  name: string;
  data: Uint8Array;
}

const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_HEADER_SIGNATURE = 0x02014b50;
const END_RECORD_SIGNATURE = 0x06054b50;
const VERSION_NEEDED = 20;
const FLAG_UTF8 = 0x0800;
// DOS timestamp for 1980-01-01 00:00:00, the earliest representable date.
const DOS_TIME = 0;
const DOS_DATE = (1 << 5) | 1;
const MAX_UINT16 = 0xffff;
const MAX_UINT32 = 0xffffffff;

/**
 * Encodes files into a ZIP archive using only the "stored" method (no
 * compression) so PNG/JSON/video payloads pass through untouched. Uses UTF-8
 * file names (general purpose flag bit 11) and has no external dependencies.
 */
export function encodeZip(entries: readonly ZipEntry[]): Uint8Array {
  if (entries.length > MAX_UINT16) {
    throw new Error(`[wgsl-engine] encodeZip supports at most ${MAX_UINT16} entries, got ${entries.length}.`);
  }
  const encoder = new TextEncoder();
  const prepared = entries.map((entry) => {
    if (!entry.name || entry.name.length === 0) {
      throw new Error('[wgsl-engine] encodeZip entries require a non-empty name.');
    }
    const nameBytes = encoder.encode(entry.name);
    const data = entry.data;
    return {
      nameBytes,
      data,
      crc: crc32(data),
      localOffset: 0,
    };
  });

  let localSize = 0;
  let centralSize = 0;
  for (const entry of prepared) {
    entry.localOffset = localSize;
    localSize += 30 + entry.nameBytes.length + entry.data.length;
    if (localSize > MAX_UINT32) {
      throw new Error('[wgsl-engine] encodeZip archive exceeds the 4 GiB non-Zip64 limit.');
    }
    centralSize += 46 + entry.nameBytes.length;
  }
  const totalSize = localSize + centralSize + 22;
  if (totalSize > MAX_UINT32) {
    throw new Error('[wgsl-engine] encodeZip archive exceeds the 4 GiB non-Zip64 limit.');
  }

  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  let offset = 0;

  for (const entry of prepared) {
    view.setUint32(offset, LOCAL_HEADER_SIGNATURE, true);
    view.setUint16(offset + 4, VERSION_NEEDED, true);
    view.setUint16(offset + 6, FLAG_UTF8, true);
    view.setUint16(offset + 8, 0, true); // stored
    view.setUint16(offset + 10, DOS_TIME, true);
    view.setUint16(offset + 12, DOS_DATE, true);
    view.setUint32(offset + 14, entry.crc, true);
    view.setUint32(offset + 18, entry.data.length, true);
    view.setUint32(offset + 22, entry.data.length, true);
    view.setUint16(offset + 26, entry.nameBytes.length, true);
    view.setUint16(offset + 28, 0, true); // extra length
    out.set(entry.nameBytes, offset + 30);
    offset += 30 + entry.nameBytes.length;
    out.set(entry.data, offset);
    offset += entry.data.length;
  }

  const centralOffset = offset;
  for (const entry of prepared) {
    view.setUint32(offset, CENTRAL_HEADER_SIGNATURE, true);
    view.setUint16(offset + 4, VERSION_NEEDED, true); // version made by
    view.setUint16(offset + 6, VERSION_NEEDED, true); // version needed
    view.setUint16(offset + 8, FLAG_UTF8, true);
    view.setUint16(offset + 10, 0, true); // stored
    view.setUint16(offset + 12, DOS_TIME, true);
    view.setUint16(offset + 14, DOS_DATE, true);
    view.setUint32(offset + 16, entry.crc, true);
    view.setUint32(offset + 20, entry.data.length, true);
    view.setUint32(offset + 24, entry.data.length, true);
    view.setUint16(offset + 28, entry.nameBytes.length, true);
    view.setUint16(offset + 30, 0, true); // extra length
    view.setUint16(offset + 32, 0, true); // comment length
    view.setUint16(offset + 34, 0, true); // disk number start
    view.setUint16(offset + 36, 0, true); // internal attributes
    view.setUint32(offset + 38, 0, true); // external attributes
    view.setUint32(offset + 42, entry.localOffset, true);
    out.set(entry.nameBytes, offset + 46);
    offset += 46 + entry.nameBytes.length;
  }

  view.setUint32(offset, END_RECORD_SIGNATURE, true);
  view.setUint16(offset + 4, 0, true); // this disk
  view.setUint16(offset + 6, 0, true); // central directory disk
  view.setUint16(offset + 8, prepared.length, true);
  view.setUint16(offset + 10, prepared.length, true);
  view.setUint32(offset + 12, centralSize, true);
  view.setUint32(offset + 16, centralOffset, true);
  view.setUint16(offset + 20, 0, true); // comment length
  return out;
}

/**
 * Triggers a browser download of `blob` under `filename` using a temporary
 * object URL and anchor click. Requires a DOM; throws otherwise.
 */
export function downloadBlob(blob: Blob, filename: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('[wgsl-engine] downloadBlob requires a browser DOM environment.');
  }
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
