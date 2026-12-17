/**
 * Kanvas GIF / MP4 downloads (stage 5): the first screen of a board (or a whole graphic) recorded frame by frame,
 * with a chosen length (3, 5 or 10 seconds), size (small / medium / large) and speed (0.5x, 1x, 2x), optionally
 * scrolling slowly down the page.
 *
 * The board runs in the background browser on a paused clock (playwright's fake time): JavaScript timers and
 * animation frames (GSAP, three.js / WebGL, Lenis, the Kanvas presets) and CSS / Web Animations are moved forward
 * exactly one frame between two pictures, so the result is smooth even when a weak PC needs longer per picture.
 * GIF: own encoder (gif.ts). MP4: the browser's own video encoder (WebCodecs, H.264, or VP9 when there is no H.264),
 * packed by mp4.ts. Nothing goes to an online service.
 */
import { randomUUID } from "node:crypto";
import type { Page } from "playwright-core";
import { GifWriter } from "./gif.js";
import { muxMp4, type Mp4Codec, type Mp4Sample } from "./mp4.js";
import { decodePng } from "./png.js";
import { DEVICE_SIZE, withBoard, withRecorderPage, type Device } from "./kanvas_shot.js";

export type RecordFormat = "gif" | "mp4";
export type RecordSize = "s" | "m" | "l";
export const RECORD_SECONDS = [3, 5, 10] as const;
export const RECORD_SPEEDS = [0.5, 1, 2] as const;
/** Width of the result per size */
export const RECORD_WIDTH: Record<RecordSize, number> = { s: 480, m: 720, l: 1080 };
export const RECORD_FPS: Record<RecordFormat, number> = { gif: 15, mp4: 30 };
export const RECORD_MIME: Record<RecordFormat, string> = { gif: "image/gif", mp4: "video/mp4" };

export const isRecordFormat = (v: unknown): v is RecordFormat => v === "gif" || v === "mp4";
export const isRecordSize = (v: unknown): v is RecordSize => v === "s" || v === "m" || v === "l";

export class RecordError extends Error {
  constructor(public code: "codec" | "busy" | "cancelled") {
    super(code);
  }
}

export interface RecordOptions {
  root: string;
  rel: string;
  device: Device;
  /** Graphic boards: their exact size */
  fixed?: { w: number; h: number };
  format: RecordFormat;
  seconds: number;
  speed: number;
  size: RecordSize;
  /** Scroll slowly from the top to the bottom of the page while recording */
  scroll: boolean;
}

export interface RecordPlan {
  /** The page (CSS px) */
  width: number;
  height: number;
  /** Picture pixels per CSS px */
  scale: number;
  /** Size of the result */
  outW: number;
  outH: number;
  fps: number;
  frames: number;
  /** Animation time between two frames (ms) */
  stepMs: number;
}

export interface RecordResult {
  data: Buffer;
  mimeType: string;
  /** mp4: the video codec used */
  codec?: Mp4Codec;
}

/** Fills in safe values for anything missing or unknown */
export function normalizeRecord(o: RecordOptions): RecordOptions {
  return {
    ...o,
    format: isRecordFormat(o.format) ? o.format : "gif",
    seconds: (RECORD_SECONDS as readonly number[]).includes(o.seconds) ? o.seconds : 5,
    speed: (RECORD_SPEEDS as readonly number[]).includes(o.speed) ? o.speed : 1,
    size: isRecordSize(o.size) ? o.size : "m",
    scroll: !!o.scroll && !o.fixed,
  };
}

export function planRecord(input: RecordOptions): RecordPlan {
  const o = normalizeRecord(input);
  const { w, h } = o.fixed ?? DEVICE_SIZE[o.device];
  // Never more than twice the design's own pixels (a small phone page is not blown up endlessly)
  const scale = Math.round(Math.min(RECORD_WIDTH[o.size] / w, 2) * 1000) / 1000;
  let outW = Math.max(16, Math.round(w * scale));
  let outH = Math.max(16, Math.round(h * scale));
  // Video encoders want even sizes (the picture is cut by one pixel at most)
  if (o.format === "mp4") {
    outW -= outW % 2;
    outH -= outH % 2;
  }
  const fps = RECORD_FPS[o.format];
  return { width: w, height: h, scale, outW, outH, fps, frames: o.seconds * fps, stepMs: (1000 / fps) * o.speed };
}

/** Hundredths of a second frame `i` stays on screen (rounded so the total stays exact) */
export const gifDelay = (i: number, fps: number) => Math.round(((i + 1) * 100) / fps) - Math.round((i * 100) / fps);

/** Scroll position of frame `i` (slow start and end) */
export function scrollAt(i: number, frames: number, max: number): number {
  if (max <= 0 || frames < 2) return 0;
  const p = i / (frames - 1);
  return Math.round((max * (1 - Math.cos(Math.PI * p))) / 2);
}

/**
 * Puts every CSS / Web Animation on the recording's clock: paused and set to the time since it first appeared
 * (animations already there at the start play from their beginning). Scroll-driven animations follow the scroll.
 */
export const ANIM_SYNC_JS = `(function(vt){
var first=!window.__kvRec,m=window.__kvRec||(window.__kvRec=new WeakMap());
document.getAnimations().forEach(function(a){
var s=m.get(a);
if(s===undefined){var ok=a.timeline===document.timeline&&(a.playState==="running"||(first&&a.playState==="finished"));s=ok?{t0:vt}:null;m.set(a,s)}
if(!s)return;
try{a.pause();a.currentTime=(vt-s.t0)*(a.playbackRate||1)}catch(e){}
})})`;

/**
 * Animation frames run by the recorder: 60 per second of animation time, the last one exactly at the moment of the
 * picture (the fake clock's own frames fall on a 16 ms grid, which would make the video stutter a little).
 */
export const RAF_JS = `(function(){var q=[],id=0;
window.requestAnimationFrame=function(cb){id++;q.push({id:id,cb:cb});return id};
window.cancelAnimationFrame=function(n){q=q.filter(function(e){return e.id!==n})};
window.__kvTick=function(){var l=q;q=[];var t=performance.now();for(var i=0;i<l.length;i++){try{l[i].cb(t)}catch(e){console.error(String(e&&e.message||e))}}};
})();`;

/** Animation-frame times (ms) between two frames: `sub` equal steps ending exactly at the next frame */
export function frameTicks(from: number, step: number): number[] {
  const sub = Math.max(1, Math.round(step / (1000 / 60)));
  return Array.from({ length: sub }, (_, k) => Math.round(from + ((k + 1) * step) / sub));
}

const START = 1_700_000_000_000;

interface Sink {
  add(png: Buffer, i: number): Promise<void>;
  finish(): Promise<RecordResult>;
}

function gifSink(plan: RecordPlan): Sink {
  let gif: GifWriter | null = null;
  return {
    async add(png, i) {
      const px = decodePng(png);
      gif ??= new GifWriter(px.width, px.height);
      gif.add(px, gifDelay(i, plan.fps));
    },
    async finish() {
      if (!gif) throw new Error("no frames");
      return { data: gif.finish(), mimeType: RECORD_MIME.gif };
    },
  };
}

/** The browser's video encoder, in a separate empty page (the board page runs on the paused clock) */
const ENCODER_JS = `(function(){
function b64(u){var s="";for(var i=0;i<u.length;i+=32768)s+=String.fromCharCode.apply(null,u.subarray(i,i+32768));return btoa(s)}
var r=window.__rec={chunks:[],desc:null,err:null,n:0};
r.setup=async function(o){
var avc=o.w*o.h<=2097152?"avc1.640028":"avc1.640033";
var list=[avc,"avc1.4d0028","avc1.42001f","vp09.00.10.08","vp09.00.40.08"];
for(var j=0;j<list.length;j++){var c=list[j];
var cfg={codec:c,width:o.w,height:o.h,bitrate:o.bitrate,framerate:o.fps,latencyMode:"quality"};
if(c.indexOf("avc1")===0)cfg.avc={format:"avc"};
try{var s=await VideoEncoder.isConfigSupported(cfg);if(!s.supported)continue}catch(e){continue}
r.enc=new VideoEncoder({output:function(ch,meta){var u=new Uint8Array(ch.byteLength);ch.copyTo(u);r.chunks.push({d:b64(u),k:ch.type==="key"});
var d=meta&&meta.decoderConfig&&meta.decoderConfig.description;if(d&&!r.desc)r.desc=b64(d instanceof ArrayBuffer?new Uint8Array(d):new Uint8Array(d.buffer,d.byteOffset,d.byteLength))},
error:function(e){r.err=String(e&&e.message||e)}});
r.enc.configure(cfg);r.canvas=new OffscreenCanvas(o.w,o.h);r.ctx=r.canvas.getContext("2d");r.fps=o.fps;
return c}
return null};
r.drain=function(){if(r.err)throw new Error(r.err);var c=r.chunks;r.chunks=[];return{c:c,desc:r.desc}};
r.add=async function(data,key){
var bin=atob(data),u=new Uint8Array(bin.length);for(var i=0;i<bin.length;i++)u[i]=bin.charCodeAt(i);
var bmp=await createImageBitmap(new Blob([u],{type:"image/jpeg"}));r.ctx.fillStyle="#fff";r.ctx.fillRect(0,0,r.canvas.width,r.canvas.height);r.ctx.drawImage(bmp,0,0);bmp.close();
var f=new VideoFrame(r.canvas,{timestamp:Math.round(r.n*1e6/r.fps),duration:Math.round(1e6/r.fps)});r.enc.encode(f,{keyFrame:key});f.close();r.n++;
while(r.enc.encodeQueueSize>2&&!r.err)await new Promise(function(ok){r.enc.addEventListener("dequeue",ok,{once:true})});
return r.drain()};
r.end=async function(){await r.enc.flush();var out=r.drain();r.enc.close();return out};
})()`;

interface EncoderOut {
  c: { d: string; k: boolean }[];
  desc: string | null;
}

async function mp4Record(rec: Page, plan: RecordPlan, frames: (add: (jpeg: Buffer, i: number) => Promise<void>) => Promise<void>): Promise<RecordResult> {
  await rec.evaluate(ENCODER_JS);
  const bitrate = Math.round(Math.min(12e6, Math.max(1.5e6, plan.outW * plan.outH * plan.fps * 0.2)));
  const codec = (await rec.evaluate(`window.__rec.setup(${JSON.stringify({ w: plan.outW, h: plan.outH, fps: plan.fps, bitrate })})`)) as string | null;
  if (!codec) throw new RecordError("codec");
  const samples: Mp4Sample[] = [];
  let desc: string | null = null;
  const take = (out: EncoderOut) => {
    for (const ch of out.c) samples.push({ data: Buffer.from(ch.d, "base64"), key: ch.k });
    desc ??= out.desc;
  };
  await frames(async (jpeg, i) => {
    take((await rec.evaluate(`window.__rec.add(${JSON.stringify(jpeg.toString("base64"))}, ${i % (plan.fps * 2) === 0})`)) as EncoderOut);
  });
  take((await rec.evaluate("window.__rec.end()")) as EncoderOut);
  const avc = codec.startsWith("avc1");
  const vp = /^vp09\.(\d+)\.(\d+)\.(\d+)/.exec(codec);
  const data = muxMp4({
    codec: avc ? "avc1" : "vp09",
    width: plan.outW,
    height: plan.outH,
    fps: plan.fps,
    ...(avc ? { description: desc ? Buffer.from(desc, "base64") : undefined } : {}),
    ...(vp ? { vp9: { profile: Number(vp[1]), level: Number(vp[2]), bitDepth: Number(vp[3]) } } : {}),
    samples,
  });
  return { data, mimeType: RECORD_MIME.mp4, codec: avc ? "avc1" : "vp09" };
}

export interface RecordHooks {
  /** After every frame */
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

/** Records one board as a GIF or MP4. */
export async function recordBoard(input: RecordOptions, hooks: RecordHooks = {}): Promise<RecordResult> {
  const o = normalizeRecord(input);
  const plan = planRecord(o);
  return withBoard(
    {
      root: o.root,
      rel: o.rel,
      width: plan.width,
      height: plan.height,
      scale: plan.scale,
      motion: true,
      prepare: async (page) => {
        await page.clock.install({ time: START });
        await page.clock.pauseAt(START);
        await page.addInitScript(RAF_JS);
      },
    },
    async ({ page, info }) => {
      const maxScroll = o.scroll ? Math.max(0, info.h - plan.height) : 0;
      const shoot = async (each: (pic: Buffer, i: number) => Promise<void>) => {
        // Timers set to 0 ms and the first animation frame run before the first picture
        await page.clock.runFor(0);
        let now = 0;
        for (let i = 0; i < plan.frames; i++) {
          if (hooks.signal?.aborted) throw new RecordError("cancelled");
          if (maxScroll) await page.evaluate(`scrollTo({ top: ${scrollAt(i, plan.frames, maxScroll)}, left: 0, behavior: "instant" })`);
          const ticks = i > 0 ? frameTicks((i - 1) * plan.stepMs, plan.stepMs) : [0];
          for (const [k, at] of ticks.entries()) {
            if (at > now) await page.clock.runFor(at - now);
            now = Math.max(now, at);
            await page.evaluate(k < ticks.length - 1 ? "window.__kvTick()" : `window.__kvTick();${ANIM_SYNC_JS}(${now})`);
          }
          const pic = await page.screenshot(o.format === "gif" ? { type: "png" } : { type: "jpeg", quality: 90 });
          await each(pic, i);
          hooks.onProgress?.(i + 1, plan.frames);
        }
      };
      if (o.format === "gif") {
        const sink = gifSink(plan);
        await shoot((pic, i) => sink.add(pic, i));
        return sink.finish();
      }
      return withRecorderPage((rec) => mp4Record(rec, plan, shoot));
    }
  );
}

// ---------------------------------------------------------------- background jobs (progress + cancel)

export interface RecordJob {
  id: string;
  state: "running" | "done" | "error";
  done: number;
  total: number;
  error?: unknown;
  result?: RecordResult;
  abort: AbortController;
  at: number;
}

const JOB_TTL_MS = 10 * 60_000;

/** One recording at a time (a weak PC); finished results wait 10 minutes to be fetched */
export class RecordJobs {
  private jobs = new Map<string, RecordJob>();
  constructor(private run: (o: RecordOptions, h: RecordHooks) => Promise<RecordResult> = recordBoard) {}

  private sweep(): void {
    const now = Date.now();
    for (const [id, j] of this.jobs) if (j.state !== "running" && now - j.at > JOB_TTL_MS) this.jobs.delete(id);
  }

  busy(): boolean {
    return [...this.jobs.values()].some((j) => j.state === "running");
  }

  start(o: RecordOptions): RecordJob {
    this.sweep();
    if (this.busy()) throw new RecordError("busy");
    const plan = planRecord(o);
    const job: RecordJob = { id: randomUUID(), state: "running", done: 0, total: plan.frames, abort: new AbortController(), at: Date.now() };
    this.jobs.set(job.id, job);
    void this.run(o, {
      signal: job.abort.signal,
      onProgress: (d) => {
        job.done = d;
      },
    }).then(
      (r) => {
        job.state = "done";
        job.result = r;
        job.at = Date.now();
      },
      (e) => {
        job.state = "error";
        job.error = e;
        job.at = Date.now();
        // A cancelled job is not kept
        if (e instanceof RecordError && e.code === "cancelled") this.jobs.delete(job.id);
      }
    );
    return job;
  }

  get(id: string): RecordJob | undefined {
    this.sweep();
    return this.jobs.get(id);
  }

  /** The finished file (removed from the list) */
  take(id: string): RecordResult | undefined {
    const j = this.jobs.get(id);
    if (j?.state !== "done" || !j.result) return undefined;
    this.jobs.delete(id);
    return j.result;
  }

  cancel(id: string): boolean {
    const j = this.jobs.get(id);
    if (!j) return false;
    j.abort.abort();
    if (j.state !== "running") this.jobs.delete(id);
    return true;
  }
}
