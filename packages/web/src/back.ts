/**
 * Back (Android's back gesture / button, and Back in the installed web app): closes what is on top, one layer
 * at a time — a menu or dialog, the /btw card, search, Settings, the right panel, the sidebar. With nothing left
 * open, the first Back shows "Press back again to exit" and a second one within 2 s leaves the app.
 */
import { useEffect, useRef, useState } from "react";
import { t } from "./i18n";
import { isPhoneApp } from "./mobileUpdate";

interface Layer {
  close: () => void;
}

/** Open layers, oldest first (the last one is on top). */
const layers: Layer[] = [];
/** Called whenever a layer opens (the installed web app re-arms its Back trap) */
let onLayerOpened: (() => void) | null = null;

/** Puts a layer on top; returns the function that takes it off again (once it has closed). */
export function pushBackLayer(close: () => void): () => void {
  const layer: Layer = { close };
  layers.push(layer);
  onLayerOpened?.();
  return () => {
    const i = layers.lastIndexOf(layer);
    if (i >= 0) layers.splice(i, 1);
  };
}

/** While `active`, Back calls `close` (layers opened later are closed first). */
export function useBackLayer(active: boolean, close: () => void): void {
  const ref = useRef(close);
  ref.current = close;
  useEffect(() => {
    if (!active) return;
    return pushBackLayer(() => ref.current());
  }, [active]);
}

/** The window is at most `px` wide (the sidebar and right panel are overlays below their breakpoints). */
export function useMaxWidth(px: number): boolean {
  const query = `(max-width: ${px}px)`;
  const [match, setMatch] = useState(() => typeof window !== "undefined" && Boolean(window.matchMedia?.(query).matches));
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return match;
}

/** Closes the layer on top; false when nothing is open. The layer leaves the list once it has really closed. */
export function closeTopLayer(): boolean {
  const top = layers[layers.length - 1];
  if (!top) return false;
  top.close();
  return true;
}

/** Tests only */
export function openLayerCount(): number {
  return layers.length;
}

/** Time a second Back has to leave the app */
export const EXIT_WINDOW_MS = 2000;

/**
 * What one Back does: "closed" a layer, "hint" (nothing open: say a second Back exits) or "exit".
 * `last` is when the previous hint was shown.
 */
export function backStep(now: number, last: number): "closed" | "hint" | "exit" {
  if (closeTopLayer()) return "closed";
  return now - last < EXIT_WINDOW_MS ? "exit" : "hint";
}

/** The installed web app (home-screen PWA): its Back would otherwise leave Raffia at once. */
function isStandaloneWebApp(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
}

/**
 * Starts handling Back (phone app: Capacitor's backButton; installed web app: the browser history).
 * Returns a function that stops it. Desktop and normal browser tabs are left alone.
 */
export function installBackHandler(showHint: (text: string) => void): () => void {
  let last = 0;
  const hint = () => {
    last = Date.now();
    showHint(t("Tekan kembali sekali lagi untuk keluar"));
  };

  if (isPhoneApp()) {
    let stopped = false;
    let remove: (() => void) | null = null;
    void import("@capacitor/app")
      .then(async ({ App }) => {
        const handle = await App.addListener("backButton", () => {
          const step = backStep(Date.now(), last);
          if (step === "exit") void App.exitApp();
          else if (step === "hint") hint();
        });
        if (stopped) void handle.remove();
        else remove = () => void handle.remove();
      })
      .catch(() => {
        /* an APK without the App plugin: Android's own Back stays */
      });
    return () => {
      stopped = true;
      remove?.();
    };
  }

  if (isStandaloneWebApp()) {
    // One extra history entry catches Back and is put back after each Back that closes something. After the
    // hint it stays away for 2 s, so the next Back really leaves (a page cannot close an installed app itself).
    let armed = false;
    let rearm: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(rearm);
      if (armed) return;
      armed = true;
      history.pushState({ raffiaBack: true }, "");
    };
    arm();
    onLayerOpened = arm;
    const onPop = () => {
      armed = false;
      if (backStep(Date.now(), 0) === "closed") return arm();
      hint();
      rearm = setTimeout(arm, EXIT_WINDOW_MS);
    };
    window.addEventListener("popstate", onPop);
    return () => {
      clearTimeout(rearm);
      onLayerOpened = null;
      window.removeEventListener("popstate", onPop);
    };
  }

  return () => undefined;
}
