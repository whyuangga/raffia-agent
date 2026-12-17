/**
 * Animated GIF writer (Kanvas GIF download), no library: every frame gets its own 256-colour palette (median cut
 * on a 5-bit colour histogram) with a light ordered dither for smooth gradients, LZW-packed. Frames that look the
 * same as the one before are merged into it (a longer pause), so still parts cost nothing. Loops forever.
 */
import type { Pixels } from "./png.js";

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** A palette of up to 256 colours for the pixels (median cut) */
export function quantize(rgba: Uint8Array, max = 256): Uint8Array {
  const count = new Uint32Array(32768);
  const sr = new Float64Array(32768);
  const sg = new Float64Array(32768);
  const sb = new Float64Array(32768);
  const step = rgba.length > 4 * 400_000 ? 8 : 4;
  for (let i = 0; i < rgba.length; i += step) {
    const r = rgba[i]!;
    const g = rgba[i + 1]!;
    const b = rgba[i + 2]!;
    const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    count[k]!++;
    sr[k]! += r;
    sg[k]! += g;
    sb[k]! += b;
  }
  const used: number[] = [];
  for (let k = 0; k < 32768; k++) if (count[k]) used.push(k);
  interface Box {
    bins: number[];
    n: number;
    score: number;
    axis: number;
  }
  const make = (bins: number[]): Box => {
    let n = 0;
    const lo = [31, 31, 31];
    const hi = [0, 0, 0];
    for (const k of bins) {
      n += count[k]!;
      const c = [k >> 10, (k >> 5) & 31, k & 31];
      for (let j = 0; j < 3; j++) {
        if (c[j]! < lo[j]!) lo[j] = c[j]!;
        if (c[j]! > hi[j]!) hi[j] = c[j]!;
      }
    }
    const range = [hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!];
    const axis = range[1]! >= range[0]! && range[1]! >= range[2]! ? 1 : range[0]! >= range[2]! ? 0 : 2;
    return { bins, n, axis, score: bins.length > 1 ? range[axis]! * Math.sqrt(n) : -1 };
  };
  const boxes: Box[] = used.length ? [make(used)] : [];
  while (boxes.length < max) {
    let best = -1;
    for (let i = 0; i < boxes.length; i++) if (boxes[i]!.score > 0 && (best < 0 || boxes[i]!.score > boxes[best]!.score)) best = i;
    if (best < 0) break;
    const box = boxes[best]!;
    const shift = box.axis === 0 ? 10 : box.axis === 1 ? 5 : 0;
    box.bins.sort((a, b) => ((a >> shift) & 31) - ((b >> shift) & 31));
    let acc = 0;
    let cut = 1;
    for (let i = 0; i < box.bins.length - 1; i++) {
      acc += count[box.bins[i]!]!;
      cut = i + 1;
      if (acc * 2 >= box.n) break;
    }
    boxes.splice(best, 1, make(box.bins.slice(0, cut)), make(box.bins.slice(cut)));
  }
  const pal = new Uint8Array(Math.max(2, boxes.length) * 3);
  boxes.forEach((box, i) => {
    let r = 0;
    let g = 0;
    let b = 0;
    for (const k of box.bins) {
      r += sr[k]!;
      g += sg[k]!;
      b += sb[k]!;
    }
    pal[i * 3] = Math.round(r / box.n);
    pal[i * 3 + 1] = Math.round(g / box.n);
    pal[i * 3 + 2] = Math.round(b / box.n);
  });
  return pal;
}

/** Palette index of every pixel (nearest colour, light ordered dither) */
export function applyPalette(px: Pixels, pal: Uint8Array, dither = true): Uint8Array {
  const n = pal.length / 3;
  const cache = new Int16Array(32768).fill(-1);
  const out = new Uint8Array(px.width * px.height);
  const d = px.data;
  for (let y = 0, i = 0; y < px.height; y++) {
    for (let x = 0; x < px.width; x++, i++) {
      const o = i * 4;
      const off = dither ? BAYER4[((y & 3) << 2) | (x & 3)]! - 7.5 : 0;
      const r = clamp(d[o]! + off);
      const g = clamp(d[o + 1]! + off);
      const b = clamp(d[o + 2]! + off);
      const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      let c = cache[k]!;
      if (c < 0) {
        const cr = ((k >> 10) << 3) | 4;
        const cg = (((k >> 5) & 31) << 3) | 4;
        const cb = ((k & 31) << 3) | 4;
        let best = 0;
        let bd = Infinity;
        for (let j = 0; j < n; j++) {
          const dr = pal[j * 3]! - cr;
          const dg = pal[j * 3 + 1]! - cg;
          const db = pal[j * 3 + 2]! - cb;
          const dist = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
          if (dist < bd) {
            bd = dist;
            best = j;
          }
        }
        cache[k] = c = best;
      }
      out[i] = c;
    }
  }
  return out;
}

const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v | 0);

/** LZW-packed image data in 255-byte sub-blocks (with the leading code size byte and the closing 0) */
export function lzw(indices: Uint8Array, minCode: number): Buffer {
  const out: number[] = [minCode];
  const block: number[] = [];
  let bits = 0;
  let acc = 0;
  const clear = 1 << minCode;
  const end = clear + 1;
  let size = minCode + 1;
  let next = end + 1;
  let dict = new Map<number, number>();
  const emit = (code: number) => {
    acc |= code << bits;
    bits += size;
    while (bits >= 8) {
      block.push(acc & 255);
      acc >>>= 8;
      bits -= 8;
      if (block.length === 255) {
        out.push(255, ...block);
        block.length = 0;
      }
    }
  };
  emit(clear);
  if (indices.length) {
    let prefix = indices[0]!;
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i]!;
      const key = prefix * 256 + k;
      const hit = dict.get(key);
      if (hit !== undefined) {
        prefix = hit;
        continue;
      }
      emit(prefix);
      if (next < 4096) {
        dict.set(key, next++);
        if (next > 1 << size && size < 12) size++;
      } else {
        emit(clear);
        dict = new Map();
        size = minCode + 1;
        next = end + 1;
      }
      prefix = k;
    }
    emit(prefix);
  }
  emit(end);
  if (bits > 0) block.push(acc & 255);
  for (let i = 0; i < block.length; i += 255) {
    const part = block.slice(i, i + 255);
    out.push(part.length, ...part);
  }
  out.push(0);
  return Buffer.from(out);
}

/** Builds an animated GIF frame by frame. */
export class GifWriter {
  private parts: Buffer[] = [];
  private pending: { body: Buffer; delay: number } | null = null;
  private last: Buffer | null = null;
  constructor(
    readonly width: number,
    readonly height: number
  ) {
    const head = Buffer.alloc(13);
    head.write("GIF89a", 0, "latin1");
    head.writeUInt16LE(width, 6);
    head.writeUInt16LE(height, 8);
    head[10] = 0x70; // no global palette, 8-bit colour resolution
    this.parts.push(head, Buffer.from([0x21, 0xff, 0x0b, ...Buffer.from("NETSCAPE2.0", "latin1"), 0x03, 0x01, 0x00, 0x00, 0x00]));
  }

  /** Adds a frame shown for `delay` hundredths of a second (same pixels as the frame before = a longer pause) */
  add(px: Pixels, delay: number): void {
    if (px.width !== this.width || px.height !== this.height) throw new Error("frame size");
    if (this.pending && this.last?.equals(px.data)) {
      this.pending.delay += delay;
      return;
    }
    this.flush();
    this.last = px.data;
    const pal = quantize(px.data);
    let bitsN = 1;
    while (1 << bitsN < pal.length / 3) bitsN++;
    const table = Buffer.alloc(3 << bitsN);
    table.set(pal.subarray(0, Math.min(pal.length, table.length)));
    const desc = Buffer.alloc(10);
    desc[0] = 0x2c;
    desc.writeUInt16LE(this.width, 5);
    desc.writeUInt16LE(this.height, 7);
    desc[9] = 0x80 | (bitsN - 1);
    const data = lzw(applyPalette(px, pal), Math.max(2, bitsN));
    this.pending = { body: Buffer.concat([desc, table, data]), delay };
  }

  private flush(): void {
    if (!this.pending) return;
    const gce = Buffer.from([0x21, 0xf9, 0x04, 0x04, 0, 0, 0, 0]);
    gce.writeUInt16LE(Math.min(65535, Math.max(2, Math.round(this.pending.delay))), 4);
    this.parts.push(gce, this.pending.body);
    this.pending = null;
  }

  finish(): Buffer {
    this.flush();
    return Buffer.concat([...this.parts, Buffer.from([0x3b])]);
  }
}
