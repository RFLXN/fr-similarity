// Compact encodings for the IndexedDB cache.
//
// Curves: dB values quantized to 0.001 dB, second-order delta, zigzag varint, then deflate.
// Smoothed FR curves change slowly, so the second differences are tiny: about 460 bytes per curve
// instead of 1,916 (Float32 x 479). The rounding error (<= 0.0005 dB) is far below what any
// ranking or displayed value can resolve.
// JSON (phone books etc.): UTF-8 text, then deflate (about 1/6 of the original).
//
// Compression uses the browser's built-in CompressionStream ("deflate-raw"); zstd/brotli are not
// available there and a WASM codec would add hundreds of KB to the bundle. Where
// CompressionStream is missing, the bytes are stored uncompressed and still decode.

const CURVE_FORMAT = 1;
const SCALE = 1000; // 0.001 dB steps

const hasStreams = typeof CompressionStream !== "undefined" && typeof DecompressionStream !== "undefined";

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(stream)).arrayBuffer());
}
export const deflate = (b: Uint8Array) => pipe(b, new CompressionStream("deflate-raw"));
export const inflate = (b: Uint8Array) => pipe(b, new DecompressionStream("deflate-raw"));

// ------------------------------------------------------------ curve packing (synchronous)

export function packCurve(c: ArrayLike<number>): Uint8Array {
  const out: number[] = [CURVE_FORMAT];
  let p1 = 0, p2 = 0; // previous value and previous first difference
  for (let i = 0; i < c.length; i++) {
    const q = Math.round(c[i] * SCALE);
    const d1 = i === 0 ? q : q - p1;
    const d2 = i <= 1 ? d1 : d1 - p2;
    p1 = q; p2 = d1;
    let z = d2 >= 0 ? d2 * 2 : -d2 * 2 - 1; // zigzag
    while (z >= 128) { out.push((z % 128) | 128); z = Math.floor(z / 128); }
    out.push(z);
  }
  return Uint8Array.from(out);
}

export function unpackCurve(b: Uint8Array): Float32Array {
  if (b[0] !== CURVE_FORMAT) throw new Error(`unknown curve format ${b[0]}`);
  const vals: number[] = [];
  let p1 = 0, p2 = 0;
  for (let i = 1; i < b.length; ) {
    let z = 0, mul = 1, byte: number;
    do { byte = b[i++]; z += (byte & 127) * mul; mul *= 128; } while (byte & 128);
    const d2 = z % 2 ? -(z + 1) / 2 : z / 2;
    const k = vals.length;
    const d1 = k <= 1 ? d2 : d2 + p2;
    const q = k === 0 ? d1 : p1 + d1;
    p1 = q; p2 = d1;
    vals.push(q / SCALE);
  }
  return Float32Array.from(vals);
}

// ------------------------------------------------------------ stored records

/** What actually goes into IndexedDB. Legacy (uncompressed) values lack the `__z` marker. */
export interface Packed { __z: "json" | "curve"; d: boolean; b: Uint8Array | null }

export const isPacked = (v: unknown): v is Packed => !!v && typeof v === "object" && "__z" in v;

async function squeeze(b: Uint8Array): Promise<{ d: boolean; b: Uint8Array }> {
  if (!hasStreams) return { d: false, b };
  try { return { d: true, b: await deflate(b) }; } catch { return { d: false, b }; }
}
const unsqueeze = (p: Packed) => (p.d ? inflate(p.b!) : Promise.resolve(p.b!));

export async function packJson(v: unknown): Promise<Packed> {
  return { __z: "json", ...(await squeeze(new TextEncoder().encode(JSON.stringify(v)))) };
}

/** Curve record as used by the data layer: c is null when the file had no usable data. */
export interface CurveRec { c: Float32Array | null }

export async function packCurveRec(r: CurveRec): Promise<Packed> {
  if (!r.c) return { __z: "curve", d: false, b: null };
  return { __z: "curve", ...(await squeeze(packCurve(r.c))) };
}

/** Decode a stored value. Legacy values written before compression are returned unchanged. */
export async function unpack<T>(stored: unknown): Promise<T> {
  if (!isPacked(stored)) return stored as T;
  if (stored.__z === "curve") return { c: stored.b ? unpackCurve(await unsqueeze(stored)) : null } as T;
  return JSON.parse(new TextDecoder().decode(await unsqueeze(stored))) as T;
}
