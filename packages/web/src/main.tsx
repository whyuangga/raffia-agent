import React from "react";
import { createRoot } from "react-dom/client";
import { Capacitor } from "@capacitor/core";
// UI typeface: Pliant (variable weight + width; the width axis gives the "Expanded" display titles)
import "@fontsource-variable/pliant/standard.css";
import "@fontsource-variable/pliant/standard-italic.css";
// runic glyphs for the Home title scramble (only the U+16A0–16F8 range; loaded on first use)
import "@fontsource/noto-sans-runic/runic-400.css";
import App from "./App";
import "./styles.css";
import "./motion.css";

// Register PWA Service Worker in production browser builds (skipped in Capacitor APK & Vite dev HMR)
if (import.meta.env.PROD && !Capacitor.isNativePlatform() && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // ignore SW registration failure
    });
  });
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
