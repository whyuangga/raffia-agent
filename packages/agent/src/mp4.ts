/**
 * MP4 file around the video frames the browser's own encoder made (WebCodecs): H.264 (avc1) or, when a browser
 * has no H.264 encoder, VP9 (vp09). One video track, no sound, the index at the start (plays while it loads).
 */

export type Mp4Codec = "avc1" | "vp09";

export interface Mp4Sample {
  data: Buffer;
  key: boolean;
}

export interface Mp4Track {
  codec: Mp4Codec;
  width: number;
  height: number;
  /** Frames per second (every sample lasts one frame) */
  fps: number;
  /** avc1: the AVCDecoderConfigurationRecord from the encoder */
  description?: Buffer;
  /** vp09: profile, level and bit depth (from the codec string, e.g. vp09.00.10.08) */
  vp9?: { profile: number; level: number; bitDepth: number };
  samples: Mp4Sample[];
}

const u8 = (n: number) => Buffer.from([n & 255]);
const u16 = (n: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n & 0xffff);
  return b;
};
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
};
const zeros = (n: number) => Buffer.alloc(n);

function box(type: string, ...body: Buffer[]): Buffer {
  const content = Buffer.concat(body);
  return Buffer.concat([u32(8 + content.length), Buffer.from(type, "latin1"), content]);
}
const full = (type: string, version: number, flags: number, ...body: Buffer[]) => box(type, u8(version), u8(flags >> 16), u16(flags), ...body);

const MATRIX = Buffer.concat([u32(0x10000), u32(0), u32(0), u32(0), u32(0x10000), u32(0), u32(0), u32(0), u32(0x40000000)]);

function sampleEntry(t: Mp4Track): Buffer {
  const visual = Buffer.concat([
    zeros(6),
    u16(1), // data reference index
    zeros(16),
    u16(t.width),
    u16(t.height),
    u32(0x00480000),
    u32(0x00480000),
    u32(0),
    u16(1), // frame count
    zeros(32), // compressor name
    u16(0x0018),
    u16(0xffff),
  ]);
  if (t.codec === "avc1") {
    if (!t.description?.length) throw new Error("avc1 needs its decoder configuration");
    return box("avc1", visual, box("avcC", t.description));
  }
  const v = t.vp9 ?? { profile: 0, level: 10, bitDepth: 8 };
  // vpcC: profile, level, bit depth + 4:2:0 (colocated) + limited range, BT.709 colours, no init data
  const vpcc = full("vpcC", 1, 0, u8(v.profile), u8(v.level), u8((v.bitDepth << 4) | (1 << 1) | 0), u8(1), u8(1), u8(1), u16(0));
  return box("vp09", visual, vpcc);
}

function moov(t: Mp4Track, offsets: number[]): Buffer {
  const n = t.samples.length;
  const durMs = Math.round((n * 1000) / t.fps);
  const keys = t.samples.flatMap((s, i) => (s.key ? [i + 1] : []));
  const stbl = box(
    "stbl",
    full("stsd", 0, 0, u32(1), sampleEntry(t)),
    full("stts", 0, 0, u32(1), u32(n), u32(1)),
    full("stss", 0, 0, u32(keys.length), ...keys.map(u32)),
    full("stsc", 0, 0, u32(1), u32(1), u32(1), u32(1)),
    full("stsz", 0, 0, u32(0), u32(n), ...t.samples.map((s) => u32(s.data.length))),
    full("stco", 0, 0, u32(n), ...offsets.map(u32))
  );
  const minf = box("minf", full("vmhd", 0, 1, zeros(8)), box("dinf", full("dref", 0, 0, u32(1), full("url ", 0, 1))), stbl);
  const mdia = box(
    "mdia",
    full("mdhd", 0, 0, u32(0), u32(0), u32(t.fps), u32(n), u16(0x55c4), u16(0)),
    full("hdlr", 0, 0, u32(0), Buffer.from("vide", "latin1"), zeros(12), Buffer.from("VideoHandler\0", "latin1")),
    minf
  );
  const tkhd = full("tkhd", 0, 3, u32(0), u32(0), u32(1), u32(0), u32(durMs), zeros(8), u16(0), u16(0), u16(0), u16(0), MATRIX, u32(t.width * 0x10000), u32(t.height * 0x10000));
  const mvhd = full("mvhd", 0, 0, u32(0), u32(0), u32(1000), u32(durMs), u32(0x10000), u16(0x100), zeros(10), MATRIX, zeros(24), u32(2));
  return box("moov", mvhd, box("trak", tkhd, mdia));
}

/** The whole .mp4 file */
export function muxMp4(t: Mp4Track): Buffer {
  if (!t.samples.length) throw new Error("no frames");
  if (!Number.isInteger(t.fps) || t.fps < 1) throw new Error("fps");
  const ftyp = box("ftyp", Buffer.from("isom", "latin1"), u32(0x200), Buffer.from(`isomiso2${t.codec}mp41`, "latin1"));
  // The index size does not depend on the offsets in it: measure once, then write the real offsets
  const moovSize = moov(t, t.samples.map(() => 0)).length;
  const dataSize = t.samples.reduce((a, s) => a + s.data.length, 0);
  let at = ftyp.length + moovSize + 8;
  const offsets = t.samples.map((s) => {
    const o = at;
    at += s.data.length;
    return o;
  });
  return Buffer.concat([ftyp, moov(t, offsets), u32(8 + dataSize), Buffer.from("mdat", "latin1"), ...t.samples.map((s) => s.data)]);
}
