import { Fragment, createElement, useSyncExternalStore, type ReactNode } from "react";
import { parseUiLang, type UiLang } from "@raffia/shared";
import type { en } from "./en";
import { loadChunk } from "../lazyChunk";

/**
 * Raffia UI translations, gettext style.
 *
 * Indonesian is the source language: the Indonesian text itself is the key, written
 * right where it is used — `t("Simpan")`. `en.ts` maps every key to English. `TKey` is
 * the set of keys in `en.ts`, so a string that has no English translation yet is a
 * type error, and the dictionary can never silently fall behind the UI.
 *
 * Placeholders: `t("{n} langkah", { n: 3 })`. Plural (English only): write
 * "one|other" in en.ts — "{n} step|{n} steps" — and pass `n`.
 * JSX inside a sentence: `tx("Buka {link} lalu …", { link: <a …>…</a> })`.
 *
 * Adding a language later = one more dictionary typed `Record<TKey, string>`.
 *
 * The English dictionary is loaded on demand (its own chunk): Indonesian users never download it, and
 * English users get it before the first render (`i18nReady()` in main.tsx). Switching to English later
 * re-renders once it has arrived; until then the Indonesian text shows.
 */

export type TKey = keyof typeof en;
export type LangPref = "auto" | UiLang;
type Params = Record<string, string | number>;

const STORAGE_KEY = "raffia.lang";
const listeners = new Set<() => void>();
/** Bumped on every change (language or dictionary loaded), so useLang() re-renders even when the language stays the same */
let revision = 0;
function notify() {
  revision++;
  listeners.forEach((l) => l());
}
const getRevision = () => revision;

function readPref(): LangPref {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === "id" || v === "en" ? v : "auto";
  } catch {
    return "auto";
  }
}

/** Language of the browser / OS (Electron and Android WebViews follow the system). Not Indonesian → English. */
export function detectLang(): UiLang {
  const list = typeof navigator === "undefined" ? [] : navigator.languages?.length ? navigator.languages : [navigator.language];
  for (const l of list) {
    const lang = parseUiLang(l);
    if (lang) return lang;
  }
  return "en";
}

let pref: LangPref = readPref();
let lang: UiLang = pref === "auto" ? detectLang() : pref;

/** English texts, once loaded (null = not yet) */
let dict: Record<string, string> | null = null;
let loading: Promise<void> | null = null;

/** Load the English dictionary (once); listeners re-render when it arrives. */
export function loadEnglish(): Promise<void> {
  loading ??= loadChunk(() => import("./en"))().then(
    (m) => {
      dict = m.en;
      notify();
    },
    (e: unknown) => {
      loading = null; // try again on the next switch
      throw e;
    }
  );
  return loading;
}

/** Resolves when the current language can be shown (English: its dictionary is loaded). */
export function i18nReady(): Promise<void> {
  return lang === "en" ? loadEnglish().catch(() => undefined) : Promise.resolve();
}

function applyDocumentLang() {
  if (typeof document !== "undefined") document.documentElement.lang = lang;
}
applyDocumentLang();

export function getLang(): UiLang {
  return lang;
}

export function getLangPref(): LangPref {
  return pref;
}

export function setLangPref(next: LangPref): void {
  pref = next;
  try {
    if (next === "auto") localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, next);
  } catch {
    /* private mode — keep it in memory */
  }
  const resolved = next === "auto" ? detectLang() : next;
  if (resolved !== lang) {
    lang = resolved;
    applyDocumentLang();
  }
  if (lang === "en" && !dict) void loadEnglish().catch(() => undefined);
  notify();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Re-render on language change. Call it in App (everything below re-renders) and in memo'd components. */
export function useLang(): UiLang {
  useSyncExternalStore(subscribe, getRevision, getRevision);
  return lang;
}

/** Same, but returns the stored preference ("auto" | "id" | "en") — for the language picker. */
export function useLangPref(): LangPref {
  return useSyncExternalStore(subscribe, getLangPref, getLangPref);
}

function fill(text: string, params?: Params): string {
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
}

function pick(key: TKey, params?: Params): string {
  if (lang === "id" || !dict) return key;
  const value: string = dict[key] ?? key;
  if (value.includes("|") && params && typeof params.n === "number") {
    const [one, other] = value.split("|");
    return params.n === 1 ? one : other;
  }
  return value;
}

/** Translate a UI string. The key is the Indonesian text. */
export function t(key: TKey, params?: Params): string {
  return fill(pick(key, params), params);
}

/** Translate text that may or may not be a known key (e.g. preset hints from @raffia/shared); unknown text is returned as is. */
export function tMaybe(text: string, params?: Params): string {
  return dict && Object.prototype.hasOwnProperty.call(dict, text) ? t(text as TKey, params) : fill(text, params);
}

/** Mark a string as translatable without translating it yet (module-level tables); call t() at render time. */
export function tk<K extends TKey>(key: K): K {
  return key;
}

/** Translate a sentence that contains React elements: placeholders whose param is a node are rendered as that node. */
export function tx(key: TKey, params: Record<string, ReactNode>): ReactNode {
  const text = pick(key, params as Params);
  const parts = text.split(/(\{\w+\})/g);
  return createElement(
    Fragment,
    null,
    ...parts.map((part, i) => {
      const m = /^\{(\w+)\}$/.exec(part);
      if (m && m[1] in params) return createElement(Fragment, { key: i }, params[m[1]]);
      return part;
    })
  );
}

/** BCP-47 locale for dates & numbers. */
export function locale(): string {
  if (lang === "id") return "id-ID";
  const nav = typeof navigator !== "undefined" ? navigator.language : "";
  if (!/^en(-|$)/i.test(nav)) return "en-US";
  try {
    // Some environments report POSIX-style tags (e.g. "en-US@posix") that make Intl throw.
    return Intl.getCanonicalLocales(nav)[0] ?? "en-US";
  } catch {
    return "en-US";
  }
}
