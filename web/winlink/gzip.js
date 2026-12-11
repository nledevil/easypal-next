// Gzip for Pat's experimental B2F compression (the "D" proposal), on the browser's CompressionStream and
// DecompressionStream (Node 18+ has them too, so the tests use the same code). A browser without them has no gzip:
// gzipAvailable() is false, the session leaves G out of its SID (so no peer sends us D) and never proposes D itself.
// There is deliberately no other fallback (Node's zlib can't load in a page).
// The data on the link is a plain gzip stream (RFC 1952), no extra header: wl2k-go v1.0.2 fbb/proposal.go writes it
// with Go's compress/gzip at BestCompression and reads it back with gzip.NewReader.
//
// Decompression is bounded: gunzip(bytes, { maxBytes }) reads the output a chunk at a time and gives up (GzipError)
// as soon as it passes maxBytes, so a small "gzip bomb" stops after maxBytes, not after filling memory.

export class GzipError extends Error {
  constructor(message) { super(message); this.name = 'GzipError'; }
}

/** The default output limit when the caller gives none (the session passes the proposal's own size). */
export const GUNZIP_DEFAULT_MAX = 8 << 20;

let forced = null;

async function readAll(stream, maxBytes) {
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch { /* already failed */ }
      throw new GzipError(`gzip: more than ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

function pickBackend() {
  if (forced) return forced;
  const CS = globalThis.CompressionStream;
  const DS = globalThis.DecompressionStream;
  if (!CS || !DS) return null;
  const through = (bytes, ts) => new Blob([bytes]).stream().pipeThrough(ts);
  return {
    name: 'streams',
    gzip: (bytes) => readAll(through(bytes, new CS('gzip')), Infinity),
    gunzip: (bytes, maxBytes) => readAll(through(bytes, new DS('gzip')), maxBytes),
  };
}

/**
 * For tests: force a backend ({ name, gzip(bytes), gunzip(bytes, maxBytes) }, both async; gunzip must throw past
 * maxBytes), or null to use the streams again (if the runtime has them).
 */
export function setGzipBackend(b) { forced = b; }
/** 'streams', a forced backend's name, or null when this runtime has no gzip. */
export function gzipBackendName() { return pickBackend()?.name ?? null; }
/** Can we gzip and gunzip here? The session offers G in its SID only if so. */
export function gzipAvailable() { return pickBackend() !== null; }

function backendOrThrow() {
  const b = pickBackend();
  if (!b) throw new GzipError('gzip: this browser has no CompressionStream/DecompressionStream');
  return b;
}

export async function gzip(bytes) {
  return backendOrThrow().gzip(bytes);
}

/**
 * Decompresses a gzip stream, at most `maxBytes` of output. Throws GzipError on anything that isn't a whole, valid
 * gzip stream, or as soon as the output passes maxBytes.
 */
export async function gunzip(bytes, { maxBytes = GUNZIP_DEFAULT_MAX } = {}) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 18 || bytes[0] !== 0x1f || bytes[1] !== 0x8b || bytes[2] !== 8) {
    throw new GzipError('gzip: not a gzip stream');
  }
  const b = backendOrThrow();
  try {
    return await b.gunzip(bytes, maxBytes);
  } catch (e) {
    if (e instanceof GzipError) throw e;
    throw new GzipError(`gzip: ${e.message || e}`);
  }
}
