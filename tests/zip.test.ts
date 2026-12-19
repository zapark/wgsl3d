import { describe, expect, it, vi } from 'vitest';
import { crc32 } from '../src/core/offline/png';
import { downloadBlob, encodeZip } from '../src/core/offline/zip';

function readUint16(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}

function readUint32(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

describe('crc32', () => {
  it('matches the standard check vector', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array(0))).toBe(0);
  });
});

describe('encodeZip', () => {
  it('writes stored local headers, central directory and EOCD for multiple entries', () => {
    const encoder = new TextEncoder();
    const files = [
      { name: 'frame_0001.png', data: new Uint8Array([1, 2, 3, 4, 5]) },
      { name: 'clip/动画.json', data: encoder.encode('{"fps":30}') },
    ];
    const zip = encodeZip(files);
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);

    // Local headers are contiguous, followed by the raw stored payloads.
    let offset = 0;
    for (const file of files) {
      const nameBytes = encoder.encode(file.name);
      expect(readUint32(view, offset)).toBe(0x04034b50);
      expect(readUint16(view, offset + 4)).toBe(20);
      expect(readUint16(view, offset + 6)).toBe(0x0800);
      expect(readUint16(view, offset + 8)).toBe(0);
      expect(readUint16(view, offset + 10)).toBe(0);
      expect(readUint16(view, offset + 12)).toBe(33);
      expect(readUint32(view, offset + 14)).toBe(crc32(file.data));
      expect(readUint32(view, offset + 18)).toBe(file.data.length);
      expect(readUint32(view, offset + 22)).toBe(file.data.length);
      expect(readUint16(view, offset + 26)).toBe(nameBytes.length);
      expect(readUint16(view, offset + 28)).toBe(0);
      expect(zip.subarray(offset + 30, offset + 30 + nameBytes.length)).toEqual(nameBytes);
      const payloadStart = offset + 30 + nameBytes.length;
      expect(zip.subarray(payloadStart, payloadStart + file.data.length)).toEqual(file.data);
      offset = payloadStart + file.data.length;
    }

    const centralOffset = offset;
    for (const file of files) {
      const nameBytes = encoder.encode(file.name);
      expect(readUint32(view, offset)).toBe(0x02014b50);
      expect(readUint16(view, offset + 4)).toBe(20);
      expect(readUint16(view, offset + 6)).toBe(20);
      expect(readUint16(view, offset + 8)).toBe(0x0800);
      expect(readUint16(view, offset + 10)).toBe(0);
      expect(readUint32(view, offset + 16)).toBe(crc32(file.data));
      expect(readUint32(view, offset + 20)).toBe(file.data.length);
      expect(readUint32(view, offset + 24)).toBe(file.data.length);
      expect(readUint16(view, offset + 28)).toBe(nameBytes.length);
      expect(zip.subarray(offset + 46, offset + 46 + nameBytes.length)).toEqual(nameBytes);
      offset += 46 + nameBytes.length;
    }
    const centralSize = offset - centralOffset;

    expect(readUint32(view, offset)).toBe(0x06054b50);
    expect(readUint16(view, offset + 4)).toBe(0);
    expect(readUint16(view, offset + 6)).toBe(0);
    expect(readUint16(view, offset + 8)).toBe(files.length);
    expect(readUint16(view, offset + 10)).toBe(files.length);
    expect(readUint32(view, offset + 12)).toBe(centralSize);
    expect(readUint32(view, offset + 16)).toBe(centralOffset);
    expect(readUint16(view, offset + 20)).toBe(0);
    expect(offset + 22).toBe(zip.length);
  });

  it('encodes an empty archive as just the EOCD record', () => {
    const zip = encodeZip([]);
    expect(zip).toHaveLength(22);
    const view = new DataView(zip.buffer);
    expect(readUint32(view, 0)).toBe(0x06054b50);
    expect(readUint16(view, 8)).toBe(0);
    expect(readUint32(view, 12)).toBe(0);
    expect(readUint32(view, 16)).toBe(0);
  });

  it('rejects entries with an empty name', () => {
    expect(() => encodeZip([{ name: '', data: new Uint8Array(1) }])).toThrow(
      '[wgsl-engine] encodeZip entries require a non-empty name.',
    );
  });
});

describe('downloadBlob', () => {
  it('creates an object URL, clicks a hidden anchor and revokes after a delay', () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const originalDocument = g.document;
    const originalURL = g.URL;
    const created: string[] = [];
    const revoked: string[] = [];
    const clicked: Array<{ href: string; download: string; removed: boolean; appended: boolean }> = [];
    const anchor = {
      href: '',
      download: '',
      style: {} as Record<string, string>,
      removed: false,
      appended: false,
      click() {
        clicked.push({ href: this.href, download: this.download, removed: this.removed, appended: this.appended });
      },
      remove() {
        this.removed = true;
      },
    };
    g.document = {
      createElement: (tag: string) => {
        expect(tag).toBe('a');
        return anchor;
      },
      body: {
        appendChild: (node: unknown) => {
          expect(node).toBe(anchor);
          anchor.appended = true;
          return node;
        },
      },
    };
    g.URL = {
      createObjectURL: () => {
        const url = 'blob:wgsl-engine/test';
        created.push(url);
        return url;
      },
      revokeObjectURL: (url: string) => {
        revoked.push(url);
      },
    };
    vi.useFakeTimers();
    try {
      downloadBlob(new Blob([new Uint8Array([1, 2, 3])]), 'frames.zip');
      expect(created).toEqual(['blob:wgsl-engine/test']);
      expect(clicked).toEqual([
        { href: 'blob:wgsl-engine/test', download: 'frames.zip', removed: false, appended: true },
      ]);
      expect(anchor.removed).toBe(true);
      expect(anchor.style.display).toBe('none');
      // The object URL is revoked on a timer, not synchronously.
      expect(revoked).toEqual([]);
      vi.advanceTimersByTime(1000);
      expect(revoked).toEqual(['blob:wgsl-engine/test']);
    } finally {
      vi.useRealTimers();
      g.document = originalDocument;
      g.URL = originalURL;
    }
  });
});
