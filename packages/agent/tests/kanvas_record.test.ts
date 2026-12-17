import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import { applyPalette, GifWriter, lzw, quantize } from "../src/gif.js";
import { muxMp4 } from "../src/mp4.js";
import { decodePng, type Pixels } from "../src/png.js";
import { frameTicks, gifDelay, normalizeRecord, planRecord, RecordError, RecordJobs, recordBoard, scrollAt, type RecordOptions, type RecordResult } from "../src/kanvas_record.js";
import { closeKanvasBrowser } from "../src/kanvas_shot.js";

// ---------------------------------------------------------------- helpers

/** PNG writer for the tests, using each row filter in turn (0–4) */
function encodePng(px: Pixels, channels: 3 | 4): Buffer {
  const stride = px.width * channels;
  const rows: Buffer[] = [];
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < px.height; y++) {
    const cur = Buffer.alloc(stride);
    for (let x = 0; x < px.width; x++) for (let c = 0; c < channels; c++) cur[x * channels + c] = px.data[(y * px.width + x) * 4 + c]!;
    const f = y % 5;
    const line = Buffer.alloc(stride + 1);
    line[0] = f;
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? cur[i - channels]! : 0;
      const b = prev[i]!;
      const c = i >= channels ? prev[i - channels]! : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      line[i + 1] = (cur[i]! - pred) & 255;
    }
    rows.push(line);
    prev = cur;
  }
  const chunk = (type: string, body: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length);
    return Buffer.concat([len, Buffer.from(type, "latin1"), body, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(px.width, 0);
  ihdr.writeUInt32BE(px.height, 4);
  ihdr[8] = 8;
  ihdr[9] = channels === 4 ? 6 : 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

function noise(w: number, h: number, seed = 1): Pixels {
  const data = Buffer.alloc(w * h * 4);
  let s = seed;
  for (let i = 0; i < data.length; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    data[i] = i % 4 === 3 ? 255 : s & 255;
  }
  return { width: w, height: h, data };
}

/** GIF LZW reader for the tests (one image block: code size byte + sub-blocks) */
function unlzw(block: Buffer, count: number): number[] {
  const minCode = block[0]!;
  const bytes: number[] = [];
  let at = 1;
  while (block[at]) {
    bytes.push(...block.subarray(at + 1, at + 1 + block[at]!));
    at += block[at]! + 1;
  }
  const clear = 1 << minCode;
  const end = clear + 1;
  let size = minCode + 1;
  let dict: number[][] = [];
  const reset = () => {
    dict = [];
    for (let i = 0; i < clear; i++) dict[i] = [i];
    dict[clear] = [];
    dict[end] = [];
    size = minCode + 1;
  };
  reset();
  const out: number[] = [];
  let prev: number[] | null = null;
  let bit = 0;
  while (out.length < count) {
    let code = 0;
    for (let i = 0; i < size; i++, bit++) code |= ((bytes[bit >> 3]! >> (bit & 7)) & 1) << i;
    if (code === clear) {
      reset();
      prev = null;
      continue;
    }
    if (code === end) break;
    let entry: number[];
    if (code < dict.length) entry = dict[code]!;
    else entry = [...prev!, prev![0]!];
    out.push(...entry);
    if (prev) {
      dict.push([...prev, entry[0]!]);
      if (dict.length === 1 << size && size < 12) size++;
    }
    prev = entry;
  }
  return out;
}

interface GifFrame {
  delay: number;
  width: number;
  height: number;
  palette: number;
  colours: Buffer;
  data: Buffer;
}

function readGif(gif: Buffer): { width: number; height: number; loops: boolean; frames: GifFrame[] } {
  expect(gif.toString("latin1", 0, 6)).toBe("GIF89a");
  const width = gif.readUInt16LE(6);
  const height = gif.readUInt16LE(8);
  let at = 13;
  let loops = false;
  let delay = 0;
  const frames: GifFrame[] = [];
  const skipBlocks = () => {
    while (gif[at]) at += gif[at]! + 1;
    at++;
  };
  for (;;) {
    const b = gif[at]!;
    if (b === 0x3b) break;
    if (b === 0x21) {
      const label = gif[at + 1]!;
      if (label === 0xff) loops ||= gif.toString("latin1", at + 3, at + 14) === "NETSCAPE2.0";
      if (label === 0xf9) delay = gif.readUInt16LE(at + 4);
      at += 2;
      skipBlocks();
    } else if (b === 0x2c) {
      const w = gif.readUInt16LE(at + 5);
      const h = gif.readUInt16LE(at + 7);
      const palette = 2 << (gif[at + 9]! & 7);
      const colours = gif.subarray(at + 10, at + 10 + palette * 3);
      at += 10 + palette * 3;
      const start = at;
      at++;
      skipBlocks();
      frames.push({ delay, width: w, height: h, palette, colours, data: gif.subarray(start, at) });
    } else throw new Error(`bad block ${b}`);
  }
  return { width, height, loops, frames };
}

interface Mp4Box {
  type: string;
  start: number;
  size: number;
}

function boxes(buf: Buffer, from = 0, to = buf.length): Mp4Box[] {
  const out: Mp4Box[] = [];
  for (let at = from; at < to; ) {
    const size = buf.readUInt32BE(at);
    out.push({ type: buf.toString("latin1", at + 4, at + 8), start: at, size });
    at += size;
  }
  return out;
}

function findBox(buf: Buffer, pathTypes: string[]): Mp4Box {
  let list = boxes(buf);
  let found: Mp4Box | undefined;
  for (const [i, type] of pathTypes.entries()) {
    found = list.find((b) => b.type === type);
    if (!found) throw new Error(`no ${type}`);
    if (i < pathTypes.length - 1) {
      const skip = type === "stsd" ? 16 : 8;
      list = boxes(buf, found.start + skip, found.start + found.size);
    }
  }
  return found!;
}

// ---------------------------------------------------------------- PNG

describe("PNG reader", () => {
  it("reads RGB and RGBA pictures with every row filter", () => {
    const px = noise(13, 11);
    for (const ch of [3, 4] as const) {
      const back = decodePng(encodePng(px, ch));
      expect(back.width).toBe(13);
      expect(back.height).toBe(11);
      expect(back.data.equals(px.data)).toBe(true);
    }
  });

  it("refuses files that are not plain 8-bit PNGs", () => {
    expect(() => decodePng(Buffer.from("not a png at all, really not one"))).toThrow();
    const png = encodePng(noise(2, 2), 4);
    png[8 + 8 + 8] = 16; // bit depth
    expect(() => decodePng(png)).toThrow(/unsupported/);
  });
});

// ---------------------------------------------------------------- GIF

describe("GIF writer", () => {
  it("keeps few colours exactly and maps every pixel to its own colour", () => {
    const px: Pixels = { width: 4, height: 1, data: Buffer.from([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 0, 0, 255]) };
    const pal = quantize(px.data);
    expect(pal.length / 3).toBe(3);
    const idx = applyPalette(px, pal, false);
    const colour = (i: number) => [...pal.subarray(idx[i]! * 3, idx[i]! * 3 + 3)];
    expect(colour(0)).toEqual([255, 0, 0]);
    expect(colour(1)).toEqual([0, 255, 0]);
    expect(colour(2)).toEqual([0, 0, 255]);
    expect(idx[3]).toBe(idx[0]);
  });

  it("never uses more than 256 colours", () => {
    expect(quantize(noise(64, 64).data).length / 3).toBeLessThanOrEqual(256);
  });

  it("LZW data reads back to the same pixels, also past a full table", () => {
    const idx = new Uint8Array(20_000);
    let s = 7;
    for (let i = 0; i < idx.length; i++) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      idx[i] = i % 300 < 150 ? (s >> 8) & 255 : 3;
    }
    expect(unlzw(lzw(idx, 8), idx.length)).toEqual([...idx]);
    const small = Uint8Array.from({ length: 999 }, (_, i) => i % 4);
    expect(unlzw(lzw(small, 2), small.length)).toEqual([...small]);
  });

  it("writes a looping animation and merges frames that did not change", () => {
    const a = noise(8, 6, 1);
    const b = noise(8, 6, 2);
    const g = new GifWriter(8, 6);
    g.add(a, 7);
    g.add({ ...a, data: Buffer.from(a.data) }, 6);
    g.add(b, 7);
    const gif = readGif(g.finish());
    expect(gif).toMatchObject({ width: 8, height: 6, loops: true });
    expect(gif.frames.map((f) => f.delay)).toEqual([13, 7]);
    expect(gif.frames[0]).toMatchObject({ width: 8, height: 6 });
    expect(unlzw(gif.frames[0]!.data, 48)).toHaveLength(48);
  });

  it("refuses a frame of another size", () => {
    expect(() => new GifWriter(4, 4).add(noise(5, 4), 5)).toThrow(/size/);
  });
});

// ---------------------------------------------------------------- MP4

describe("MP4 file", () => {
  const samples = [
    { data: Buffer.from([1, 2, 3]), key: true },
    { data: Buffer.from([4, 5]), key: false },
    { data: Buffer.from([6, 7, 8, 9]), key: false },
    { data: Buffer.from([10]), key: true },
  ];

  it("H.264: index first, sample offsets point at the frames", () => {
    const mp4 = muxMp4({ codec: "avc1", width: 640, height: 360, fps: 30, description: Buffer.from([1, 0x64, 0, 0x28, 0xff]), samples });
    expect(boxes(mp4).map((b) => b.type)).toEqual(["ftyp", "moov", "mdat"]);
    const stco = findBox(mp4, ["moov", "trak", "mdia", "minf", "stbl", "stco"]);
    const offsets = [0, 1, 2, 3].map((i) => mp4.readUInt32BE(stco.start + 16 + i * 4));
    offsets.forEach((o, i) => expect(mp4.subarray(o, o + samples[i]!.data.length).equals(samples[i]!.data)).toBe(true));
    const stss = findBox(mp4, ["moov", "trak", "mdia", "minf", "stbl", "stss"]);
    expect(mp4.readUInt32BE(stss.start + 12)).toBe(2);
    expect([mp4.readUInt32BE(stss.start + 16), mp4.readUInt32BE(stss.start + 20)]).toEqual([1, 4]);
    const avc1 = findBox(mp4, ["moov", "trak", "mdia", "minf", "stbl", "stsd", "avc1"]);
    expect([mp4.readUInt16BE(avc1.start + 32), mp4.readUInt16BE(avc1.start + 34)]).toEqual([640, 360]);
    const mdhd = findBox(mp4, ["moov", "trak", "mdia", "mdhd"]);
    expect([mp4.readUInt32BE(mdhd.start + 20), mp4.readUInt32BE(mdhd.start + 24)]).toEqual([30, 4]);
    const mvhd = findBox(mp4, ["moov", "mvhd"]);
    expect(mp4.readUInt32BE(mvhd.start + 24)).toBe(133);
  });

  it("VP9 gets its own sample description", () => {
    const mp4 = muxMp4({ codec: "vp09", width: 320, height: 240, fps: 15, vp9: { profile: 0, level: 10, bitDepth: 8 }, samples });
    const vp = findBox(mp4, ["moov", "trak", "mdia", "minf", "stbl", "stsd", "vp09"]);
    expect(mp4.toString("latin1", vp.start + 86 + 4, vp.start + 86 + 8)).toBe("vpcC");
  });

  it("needs frames, a whole frame rate and the H.264 configuration", () => {
    expect(() => muxMp4({ codec: "avc1", width: 2, height: 2, fps: 30, description: Buffer.from([1]), samples: [] })).toThrow();
    expect(() => muxMp4({ codec: "avc1", width: 2, height: 2, fps: 29.97, description: Buffer.from([1]), samples })).toThrow();
    expect(() => muxMp4({ codec: "avc1", width: 2, height: 2, fps: 30, samples })).toThrow();
  });
});

// ---------------------------------------------------------------- plan

const base: RecordOptions = { root: "/x", rel: "desain/a/index.html", device: "pc", format: "gif", seconds: 5, speed: 1, size: "m", scroll: false };

describe("recording plan", () => {
  it("sizes, frames and the animation step", () => {
    expect(planRecord(base)).toEqual({ width: 1440, height: 900, scale: 0.5, outW: 720, outH: 450, fps: 15, frames: 75, stepMs: 1000 / 15 });
    const mp4 = planRecord({ ...base, format: "mp4", seconds: 3, speed: 2, size: "l" });
    expect(mp4).toMatchObject({ outW: 1080, outH: 674, fps: 30, frames: 90, stepMs: (1000 / 30) * 2 });
  });

  it("MP4 sizes are even; small pages are blown up at most twice", () => {
    const hp = planRecord({ ...base, device: "hp", format: "mp4", size: "l" });
    expect(hp.scale).toBe(2);
    expect([hp.outW % 2, hp.outH % 2]).toEqual([0, 0]);
    const odd = planRecord({ ...base, fixed: { w: 333, h: 333 }, format: "mp4", size: "s" });
    expect([odd.outW, odd.outH]).toEqual([480, 480]);
  });

  it("unknown choices fall back to safe values; graphics never scroll", () => {
    const n = normalizeRecord({ ...base, format: "webm" as never, seconds: 60, speed: 7, size: "xl" as never, scroll: true, fixed: { w: 100, h: 100 } });
    expect(n).toMatchObject({ format: "gif", seconds: 5, speed: 1, size: "m", scroll: false });
  });

  it("GIF pauses add up to the exact length", () => {
    const total = Array.from({ length: 150 }, (_, i) => gifDelay(i, 15)).reduce((a, b) => a + b, 0);
    expect(total).toBe(1000);
    expect(new Set(Array.from({ length: 15 }, (_, i) => gifDelay(i, 15)))).toEqual(new Set([6, 7]));
  });

  it("animation frames: 60 per second, the last one exactly at the picture", () => {
    expect(frameTicks(0, 1000 / 15)).toEqual([17, 33, 50, 67]);
    expect(frameTicks(1000 / 30, 1000 / 30)).toEqual([50, 67]);
    expect(frameTicks(0, (1000 / 30) * 0.5)).toEqual([17]);
  });

  it("scrolls from the top to the bottom, slowly at both ends", () => {
    expect(scrollAt(0, 30, 900)).toBe(0);
    expect(scrollAt(29, 30, 900)).toBe(900);
    expect(scrollAt(1, 30, 900)).toBeLessThan(scrollAt(15, 30, 900) - scrollAt(14, 30, 900));
    expect(scrollAt(5, 30, 0)).toBe(0);
  });
});

// ---------------------------------------------------------------- jobs

describe("recording jobs", () => {
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
  };

  it("reports progress, keeps one at a time and hands the file over once", async () => {
    let finish!: (r: RecordResult) => void;
    const jobs = new RecordJobs((_o, h) => {
      h.onProgress?.(10, 75);
      return new Promise((ok) => (finish = ok));
    });
    const job = jobs.start(base);
    expect(job.total).toBe(75);
    expect(jobs.get(job.id)?.done).toBe(10);
    expect(() => jobs.start(base)).toThrow(RecordError);
    finish({ data: Buffer.from("GIF"), mimeType: "image/gif" });
    await until(() => jobs.get(job.id)?.state === "done");
    expect(jobs.take(job.id)?.data.toString()).toBe("GIF");
    expect(jobs.take(job.id)).toBeUndefined();
    expect(jobs.busy()).toBe(false);
  });

  it("cancel stops the recording and forgets it", async () => {
    let seen: AbortSignal | undefined;
    const jobs = new RecordJobs(
      (_o, h) =>
        new Promise((_ok, fail) => {
          seen = h.signal;
          h.signal?.addEventListener("abort", () => fail(new RecordError("cancelled")));
        })
    );
    const job = jobs.start(base);
    expect(jobs.cancel(job.id)).toBe(true);
    expect(seen?.aborted).toBe(true);
    await until(() => !jobs.get(job.id));
    expect(jobs.get(job.id)).toBeUndefined();
    expect(jobs.cancel("nope")).toBe(false);
  });

  it("a failed recording keeps its error for the Kanvas", async () => {
    const jobs = new RecordJobs(async () => {
      throw new RecordError("codec");
    });
    const job = jobs.start({ ...base, format: "mp4" });
    await until(() => jobs.get(job.id)?.state === "error");
    expect((jobs.get(job.id)?.error as RecordError).code).toBe("codec");
    expect(jobs.take(job.id)).toBeUndefined();
  });
});

// ---------------------------------------------------------------- real browser (set RAFFIA_KANVAS_BROWSER)

describe.skipIf(!process.env.RAFFIA_KANVAS_BROWSER)("recording a board (real browser)", () => {
  const ws = mkdtempSync(path.join(tmpdir(), "raffia-rec-"));
  const rel = "desain/gerak/index/arah-a/index.html";
  mkdirSync(path.join(ws, path.dirname(rel)), { recursive: true });
  // A box moved by JavaScript time: at frame i (15 fps, 1x) it is at i * 20 CSS px
  writeFileSync(
    path.join(ws, rel),
    `<!doctype html><html><head><style>body{margin:0;background:#fff}#b{position:absolute;top:0;left:0;width:20px;height:20px;background:#000}</style></head><body><div id="b"></div><script>const t0=performance.now();(function f(){document.getElementById("b").style.left=Math.floor((performance.now()-t0)/1000*300)+"px";requestAnimationFrame(f)})()</script></body></html>`
  );
  afterAll(async () => {
    await closeKanvasBrowser();
    rmSync(ws, { recursive: true, force: true });
  });

  it("GIF frames follow the animation clock exactly", async () => {
    const r = await recordBoard({ ...base, root: ws, rel, fixed: { w: 480, h: 40 }, seconds: 3, size: "s" });
    const gif = readGif(r.data);
    expect(gif.width).toBe(480);
    // One picture every 1/15 s of animation time: left = 20 * i
    const lefts = gif.frames.slice(0, 12).map((f) => {
      const idx = unlzw(f.data, f.width * f.height);
      const row = idx.slice(10 * f.width, 11 * f.width);
      return row.findIndex((c) => f.colours[c * 3]! < 60);
    });
    // (times are whole milliseconds, so a frame may be one pixel early)
    lefts.forEach((x, i) => expect(Math.abs(x - 20 * i)).toBeLessThanOrEqual(1));
  }, 120_000);

  it("MP4 comes out as a playable file", async () => {
    const r = await recordBoard({ ...base, root: ws, rel, fixed: { w: 480, h: 40 }, format: "mp4", seconds: 3, size: "s" });
    expect(r.mimeType).toBe("video/mp4");
    expect(boxes(r.data).map((b) => b.type)).toEqual(["ftyp", "moov", "mdat"]);
    expect(r.codec === "avc1" || r.codec === "vp09").toBe(true);
  }, 120_000);
});
