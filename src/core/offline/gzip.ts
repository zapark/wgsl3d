// gzip helpers built on the platform Compression Streams API (browsers and Node 18+).

type ByteTransform = TransformStream<Uint8Array, Uint8Array>;

async function pipeThroughCompression(
  data: Uint8Array,
  createTransform: () => ByteTransform,
): Promise<Uint8Array> {
  const input = new Uint8Array(data);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(input);
      controller.close();
    },
  }).pipeThrough(createTransform());
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        parts.push(value);
        total += value.length;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Compresses bytes into a gzip stream (RFC 1952). */
export async function gzipBytes(data: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream === 'undefined') {
    throw new Error('[wgsl-engine] gzipBytes requires CompressionStream("gzip") support.');
  }
  return pipeThroughCompression(
    data,
    () => new CompressionStream('gzip') as unknown as ByteTransform,
  );
}

/** Decompresses a gzip stream back into raw bytes. */
export async function gunzipBytes(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('[wgsl-engine] gunzipBytes requires DecompressionStream("gzip") support.');
  }
  return pipeThroughCompression(
    data,
    () => new DecompressionStream('gzip') as unknown as ByteTransform,
  );
}
