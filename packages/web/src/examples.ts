/**
 * Example tasks under the Home composer: clicking one fills the composer (nothing is sent).
 * They can be hidden from Home and shown again in Settings → General (stored per browser, kept in backups).
 */
import { useSyncExternalStore } from "react";
import { tk, type TKey } from "./i18n";

export type ExampleIcon = "file" | "globe" | "folder" | "clock";

export interface ExampleTask {
  id: string;
  icon: ExampleIcon;
  /** Short card title (catalog key) */
  title: TKey;
  /** What goes into the composer (catalog key) */
  prompt: TKey;
}

export const EXAMPLE_TASKS: ExampleTask[] = [
  {
    id: "excel",
    icon: "file",
    title: tk("Buat file Excel pengeluaran"),
    prompt: tk("Buat file Excel pengeluaran bulanan berisi kolom tanggal, kategori, dan jumlah, lengkap dengan total per kategori."),
  },
  {
    id: "news",
    icon: "globe",
    title: tk("Rangkum berita teknologi"),
    prompt: tk("Cari berita teknologi terbaru minggu ini, lalu rangkum jadi 5 poin singkat beserta sumbernya."),
  },
  {
    id: "folder",
    icon: "folder",
    title: tk("Jelaskan isi folder kerja"),
    prompt: tk("Lihat isi folder kerja, lalu jelaskan singkat apa saja file di dalamnya dan gunanya."),
  },
  {
    id: "schedule",
    icon: "clock",
    title: tk("Ringkasan berita tiap pagi"),
    prompt: tk("Setiap hari jam 07.00, buatkan ringkasan berita utama Indonesia hari itu."),
  },
];

const KEY = "raffia.examples";
const listeners = new Set<() => void>();

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === "hidden";
  } catch {
    return false;
  }
}

let hidden = read();

export function examplesHidden(): boolean {
  return hidden;
}

export function setExamplesHidden(next: boolean): void {
  hidden = next;
  try {
    if (next) localStorage.setItem(KEY, "hidden");
    else localStorage.removeItem(KEY);
  } catch {
    /* storage blocked: applies for this session */
  }
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useExamplesHidden(): boolean {
  return useSyncExternalStore(subscribe, examplesHidden, examplesHidden);
}
