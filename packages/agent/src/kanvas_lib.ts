/**
 * Kanvas libraries, kept offline: GSAP, three.js, Lenis, Tailwind (browser build) and React 18 + Babel (React designs).
 *
 * The first design that asks for a library downloads its pinned npm tarball once (registry.npmjs.org, checked
 * against the sha512 integrity below), keeps the few files it needs in Raffia's own cache, and copies them into
 * `desain/_lib/` of the work folder. Designs load them with relative paths (`../../_lib/gsap/gsap.min.js`), so they
 * work without internet afterwards and also when the folder is opened outside Raffia. Nothing is bundled in the
 * installer.
 */
import { createHash } from "node:crypto";
import { copyFile, mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { KANVAS_DIR, type DesignLib } from "@raffia/shared";

/** Libraries a design can ask for; "react" comes with the React tech choice */
export type KanvasLib = DesignLib | "react";

interface LibSpec {
  pkg: string;
  version: string;
  integrity: string;
  /** Path inside the tarball (without "package/") → path under desain/_lib/ */
  files: Record<string, string>;
}

export const LIB_DIR = "_lib";

export const KANVAS_LIBS: Record<KanvasLib, LibSpec[]> = {
  gsap: [
    {
      pkg: "gsap",
      version: "3.15.1",
      integrity: "sha512-63yjWRFWj3QRP1UOuD8kcidCcy3nxb1mMRpwHr/xJRvPfm9GtWOXFAYUiL0ro1fgPq2nY53LR+98pAgy9BumBg==",
      files: { "dist/gsap.min.js": "gsap/gsap.min.js", "dist/ScrollTrigger.min.js": "gsap/ScrollTrigger.min.js" },
    },
  ],
  lenis: [
    {
      pkg: "lenis",
      version: "1.3.30",
      integrity: "sha512-RrYCD1E2Nzyy5dk70yxDCz7DMTLvAixy/dk4XA4XNJD4rHrDzmNVM5xsMydDVUJb78dDCnKHOyX5fPBYZkMLMw==",
      files: { "dist/lenis.min.js": "lenis/lenis.min.js", "dist/lenis.css": "lenis/lenis.css", LICENSE: "lenis/LICENSE" },
    },
  ],
  three: [
    {
      pkg: "three",
      version: "0.187.0",
      integrity: "sha512-Qiu7R+Cmh8CstZsY1uJOSWnVlfo7ZtNLV7mF8Jltk3LB3AtDu9cRZlcnRKkAk8Y4z6KKw35z7Y7Urd7jWY8etA==",
      files: {
        "build/three.module.js": "three/three.module.js",
        "build/three.core.js": "three/three.core.js",
        "examples/jsm/controls/OrbitControls.js": "three/addons/controls/OrbitControls.js",
        "examples/jsm/loaders/GLTFLoader.js": "three/addons/loaders/GLTFLoader.js",
        "examples/jsm/utils/BufferGeometryUtils.js": "three/addons/utils/BufferGeometryUtils.js",
        "examples/jsm/utils/SkeletonUtils.js": "three/addons/utils/SkeletonUtils.js",
        LICENSE: "three/LICENSE",
      },
    },
  ],
  tailwind: [
    {
      pkg: "@tailwindcss/browser",
      version: "4.3.5",
      integrity: "sha512-jm+efl1BzNaCMLSd1gSApQjaXYbuiwUtJLVPA2JVEZqN1MluOlZLR2LVnWvokY9B6Di1uJKq4SGMS/rupr0kbg==",
      files: { "dist/index.global.js": "tailwind/tailwind.js", LICENSE: "tailwind/LICENSE" },
    },
  ],
  react: [
    {
      pkg: "react",
      version: "18.3.1",
      integrity: "sha512-wS+hAgJShR0KhEvPJArfuPVN1+Hz1t0Y6n5jLrGQbkb4urgPE/0Rve+1kMB1v/oWgHgm4WIcV+i7F2pTVj+2iQ==",
      files: { "umd/react.production.min.js": "react/react.production.min.js", LICENSE: "react/LICENSE-react" },
    },
    {
      pkg: "react-dom",
      version: "18.3.1",
      integrity: "sha512-5m4nQKp+rZRb09LNH59GM4BxTh9251/ylbKIbpe7TpGxfJ+9kv6BLkLBXIjjspbgbnIBNqlI23tRnTWT0snUIw==",
      files: { "umd/react-dom.production.min.js": "react/react-dom.production.min.js" },
    },
    {
      pkg: "@babel/standalone",
      version: "7.29.17",
      integrity: "sha512-PLJypvxUX7OwFVf69uCAdl7+fmnA3s4ddMzm6NDOXM+24Mk5Ytwq1wmZYxSMRGXyJHqHg712g+egHb4s5TP1AQ==",
      files: { "babel.min.js": "react/babel.min.js", LICENSE: "react/LICENSE-babel" },
    },
  ],
};

export const tarballUrl = (s: Pick<LibSpec, "pkg" | "version">) =>
  `https://registry.npmjs.org/${s.pkg}/-/${s.pkg.split("/").pop()}-${s.version}.tgz`;

export const integrityOf = (buf: Buffer) => `sha512-${createHash("sha512").update(buf).digest("base64")}`;

const cstr = (b: Buffer, start: number, len: number) => {
  const part = b.subarray(start, start + len);
  const end = part.indexOf(0);
  return part.subarray(0, end < 0 ? part.length : end).toString("utf8");
};

/** The wanted files of a (ustar / GNU / pax) tar archive, by their full names. */
export function untar(buf: Buffer, want: ReadonlySet<string>): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let off = 0;
  let longName: string | null = null;
  let paxPath: string | null = null;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    let name = cstr(h, 0, 100);
    const prefix = cstr(h, 345, 155);
    if (prefix) name = `${prefix}/${name}`;
    const size = parseInt(cstr(h, 124, 12).trim() || "0", 8) || 0;
    const type = h[156] ? String.fromCharCode(h[156]) : "0";
    off += 512;
    const body = buf.subarray(off, off + size);
    if (type === "L") longName = cstr(body, 0, size);
    else if (type === "x") {
      const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString("utf8"));
      paxPath = m ? m[1] : null;
    } else if (type !== "g") {
      const full = longName ?? paxPath ?? name;
      if ((type === "0" || type === "7") && want.has(full)) out.set(full, Buffer.from(body));
      longName = null;
      paxPath = null;
    }
    off += Math.ceil(size / 512) * 512;
  }
  return out;
}

const exists = (p: string) => stat(p).then((s) => s.isFile(), () => false);

export interface EnsureOptions {
  /** Raffia's own copy of the downloaded files (one folder per package version) */
  cacheDir: string;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
}

/** Puts one package's files into <root>/desain/_lib (from the cache, else downloaded once). */
async function ensureSpec(root: string, spec: LibSpec, opts: EnsureOptions): Promise<void> {
  const libRoot = path.join(root, KANVAS_DIR, LIB_DIR);
  const targets = Object.values(spec.files).map((to) => path.join(libRoot, to));
  if ((await Promise.all(targets.map(exists))).every(Boolean)) return;
  const cache = path.join(opts.cacheDir, `${spec.pkg.replace(/[\\/]/g, "__")}@${spec.version}`);
  const cached = Object.values(spec.files).map((to) => path.join(cache, to));
  if (!(await Promise.all(cached.map(exists))).every(Boolean)) {
    const fetchFn = opts.fetchFn ?? fetch;
    const signal = opts.signal ? AbortSignal.any([opts.signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000);
    const res = await fetchFn(tarballUrl(spec), { signal });
    if (!res.ok) throw new Error(`${spec.pkg}: HTTP ${res.status}`);
    const tgz = Buffer.from(await res.arrayBuffer());
    if (integrityOf(tgz) !== spec.integrity) throw new Error(`${spec.pkg}: integrity mismatch`);
    const files = untar(gunzipSync(tgz), new Set(Object.keys(spec.files).map((f) => `package/${f}`)));
    for (const [from, to] of Object.entries(spec.files)) {
      const data = files.get(`package/${from}`);
      if (!data) throw new Error(`${spec.pkg}: ${from} missing`);
      const dest = path.join(cache, to);
      await mkdir(path.dirname(dest), { recursive: true });
      await writeFile(dest, data);
    }
  }
  for (const to of Object.values(spec.files)) {
    const dest = path.join(libRoot, to);
    if (await exists(dest)) continue;
    await mkdir(path.dirname(dest), { recursive: true });
    await copyFile(path.join(cache, to), dest);
  }
}

/** Makes the libraries available under desain/_lib/; returns which ones are ready (false = download failed / offline). */
export async function ensureKanvasLibs(root: string, wanted: readonly KanvasLib[], opts: EnsureOptions): Promise<Partial<Record<KanvasLib, boolean>>> {
  const ready: Partial<Record<KanvasLib, boolean>> = {};
  for (const lib of [...new Set(wanted)]) {
    const specs = KANVAS_LIBS[lib];
    if (!specs) continue;
    try {
      for (const spec of specs) await ensureSpec(root, spec, opts);
      ready[lib] = true;
    } catch (e) {
      console.warn(`[kanvas] library ${lib} not available: ${(e as Error)?.message ?? e}`);
      ready[lib] = false;
    }
  }
  return ready;
}

