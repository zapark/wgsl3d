// Progressive .wgnm decoding: feed arbitrary chunks over the network and receive the header, the coarse copy
// and the full DAG as soon as each is complete, so a loader can display something while the rest arrives.
import {
  NANITE_MODEL_MAGIC,
  NANITE_MODEL_PREFIX_BYTES,
  NANITE_MODEL_VERSION,
  decodeNaniteModelHeader,
  decodeNaniteModelPart,
  type DecodedNaniteModel,
  type NaniteModelHeader,
} from './model';
import type { NaniteDag } from './types';

const MAX_HEADER_BYTES = 8 * 1024 * 1024;

export interface NaniteModelStreamCallbacks {
  /** Called once the JSON header is parsed; `dataStart` is the byte offset of the data section. */
  onHeader?: (header: NaniteModelHeader, dataStart: number) => void;
  /** Called once the leading coarse copy section is complete. */
  onCoarse?: (coarse: NaniteDag, header: NaniteModelHeader) => void;
  /** Called once the full DAG section is complete. */
  onFull?: (full: NaniteDag, header: NaniteModelHeader) => void;
}

/** Incremental decoder for `.wgnm` files; `push` may be called with chunks of any size. */
export class NaniteModelStreamDecoder {
  private readonly callbacks: NaniteModelStreamCallbacks;
  private data = new Uint8Array(0);
  private parsedHeader: NaniteModelHeader | null = null;
  private parsedDataStart = 0;
  private expected = 0;
  private coarseDag: NaniteDag | null = null;
  private fullDag: NaniteDag | null = null;
  private finished = false;

  constructor(callbacks: NaniteModelStreamCallbacks = {}) {
    this.callbacks = callbacks;
  }

  get header(): NaniteModelHeader | null {
    return this.parsedHeader;
  }

  get coarse(): NaniteDag | null {
    return this.coarseDag;
  }

  get full(): NaniteDag | null {
    return this.fullDag;
  }

  /** Bytes received so far (buffered until completion). */
  get receivedBytes(): number {
    return this.data.length;
  }

  /** Total file size once the header is known, otherwise 0. */
  get expectedBytes(): number {
    return this.expected;
  }

  /** True once the full DAG has been decoded. */
  get done(): boolean {
    return this.fullDag !== null;
  }

  push(chunk: Uint8Array): void {
    if (this.finished) {
      throw new Error('[wgsl-engine] .wgnm stream decoder received data after completion.');
    }
    if (chunk.length === 0) return;
    const next = new Uint8Array(this.data.length + chunk.length);
    next.set(this.data, 0);
    next.set(chunk, this.data.length);
    this.data = next;
    this.advance();
  }

  /** Marks the stream ended; throws when the header or model data was incomplete. */
  finish(): void {
    if (this.finished) return;
    if (this.fullDag === null) {
      if (!this.parsedHeader) {
        if (this.data.length < NANITE_MODEL_PREFIX_BYTES) {
          throw new Error(
            `[wgsl-engine] .wgnm stream ended before the header was complete (${this.data.length} bytes).`,
          );
        }
        throw new Error('[wgsl-engine] .wgnm stream ended before the header was complete.');
      }
      throw new Error(`[wgsl-engine] .wgnm stream ended early (${this.data.length} of ${this.expected} bytes).`);
    }
    this.finished = true;
    this.data = new Uint8Array(0);
  }

  private advance(): void {
    if (!this.parsedHeader) {
      if (this.data.length < NANITE_MODEL_PREFIX_BYTES) return;
      for (let i = 0; i < 4; i++) {
        if (this.data[i] !== NANITE_MODEL_MAGIC.charCodeAt(i)) {
          throw new Error('[wgsl-engine] Not a .wgnm Nanite model (bad magic).');
        }
      }
      const dv = new DataView(this.data.buffer, this.data.byteOffset, this.data.byteLength);
      const version = dv.getUint32(4, true);
      if (version !== NANITE_MODEL_VERSION) {
        throw new Error(`[wgsl-engine] Unsupported .wgnm version ${version}; expected ${NANITE_MODEL_VERSION}.`);
      }
      const headerLength = dv.getUint32(8, true);
      if (headerLength > MAX_HEADER_BYTES) {
        throw new Error(`[wgsl-engine] .wgnm header length ${headerLength} exceeds the ${MAX_HEADER_BYTES}-byte limit.`);
      }
      if (this.data.length < NANITE_MODEL_PREFIX_BYTES + headerLength) return;
      const { header, dataStart } = decodeNaniteModelHeader(this.data);
      this.parsedHeader = header;
      this.parsedDataStart = dataStart;
      this.expected = dataStart + header.coarse.bytes + header.full.bytes;
      this.callbacks.onHeader?.(header, dataStart);
    }
    const header = this.parsedHeader;
    const dataStart = this.parsedDataStart;
    const coarseEnd = dataStart + header.coarse.bytes;
    if (!this.coarseDag && this.data.length >= coarseEnd) {
      this.coarseDag = decodeNaniteModelPart(header, this.data, dataStart, 'coarse');
      this.callbacks.onCoarse?.(this.coarseDag, header);
    }
    if (!this.fullDag && this.data.length >= this.expected) {
      this.fullDag = decodeNaniteModelPart(header, this.data, dataStart, 'full');
      this.callbacks.onFull?.(this.fullDag, header);
    }
  }
}

/**
 * Reads a `.wgnm` model from a fetch `ReadableStream` (or any async iterable of chunks),
 * invoking callbacks as the header, coarse copy and full DAG become available.
 */
export async function readNaniteModelStream(
  source: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>,
  callbacks: NaniteModelStreamCallbacks = {},
): Promise<DecodedNaniteModel> {
  const decoder = new NaniteModelStreamDecoder(callbacks);
  const iterable = source as AsyncIterable<Uint8Array>;
  if (typeof iterable[Symbol.asyncIterator] === 'function') {
    for await (const chunk of iterable) decoder.push(chunk);
  } else {
    const reader = (source as ReadableStream<Uint8Array>).getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) decoder.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  }
  decoder.finish();
  return { header: decoder.header!, coarse: decoder.coarse!, full: decoder.full! };
}
