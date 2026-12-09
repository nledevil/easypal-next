// Gzip for Pat's experimental B2F compression (the "D" proposal). One small wrapper: the browser's
// CompressionStream/DecompressionStream where they exist, otherwise Node's zlib (tests, older runtimes).
// The data on the link is a plain gzip stream (RFC 1952), no extra header: wl2k-go v1.0.2 fbb/proposal.go writes it
// with Go's compress/gzip at BestCompression and reads it back with gzip.NewReader.

export class GzipError extends Error {
  constructor(message) { super(message); this.name = 'GzipError'; }
}

let backend = null;

async function pickBackend() {
  if (backend) return backend;
  const CS = globalThis.CompressionStream;
  const DS = globalThis.DecompressionStream;
  if (CS && DS) {
    const run = async (stream, bytes) => {
      const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
      return new Uint8Array(await out.arrayBuffer());
    };
    backend = {
      name: 'streams',
      gzip: (bytes) => run(new CS('gzip'), bytes),
      gunzip: (bytes) => run(new DS('gzip'), bytes),
    };
  } else {
    const zlib = await import('node:zlib');
    backend = {
      name: 'zlib',
      gzip: async (bytes) => new Uint8Array(zlib.gzipSync(bytes, { level: 9 })),
      gunzip: async (bytes) => new Uint8Array(zlib.gunzipSync(bytes)),
    };
  }
  return backend;
}

/** For tests: force a backend ({ name, gzip(bytes), gunzip(bytes) }, both async), or null to pick again. */
export function setGzipBackend(b) { backend = b; }
export async function gzipBackendName() { return (await pickBackend()).name; }

export async function gzip(bytes) {
  return (await pickBackend()).gzip(bytes);
}

/** Decompresses a gzip stream. Throws GzipError on anything that isn't a whole, valid gzip stream. */
export async function gunzip(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 18 || bytes[0] !== 0x1f || bytes[1] !== 0x8b || bytes[2] !== 8) {
    throw new GzipError('gzip: not a gzip stream');
  }
  try {
    return await (await pickBackend()).gunzip(bytes);
  } catch (e) {
    throw new GzipError(`gzip: ${e.message || e}`);
  }
}
