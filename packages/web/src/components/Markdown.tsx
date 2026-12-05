/**
 * Markdown (chat replies, .md files in the right panel). The markdown library is the biggest part of the UI,
 * so it is its own chunk: the first screen does not wait for it, App preloads it when the browser is idle, and
 * until it has arrived the text shows as plain text.
 */
import { lazy, Suspense } from "react";
import type { Components } from "react-markdown";
import { loadChunk } from "../lazyChunk";

/** Until (or if) the markdown chunk cannot be loaded: the text as it is */
function Plain({ children }: { children: string; components?: Components }) {
  return <div className="md-plain">{children}</div>;
}

const load = loadChunk(() => import("./MarkdownImpl"), () => ({ default: Plain }));
const MarkdownImpl = lazy(load);

/** Start loading the markdown chunk (idle time after start-up), so a reply never waits for it. */
export function preloadMarkdown(): void {
  void load().catch(() => undefined);
}

export default function Markdown({ children, components }: { children: string; components?: Components }) {
  return (
    <Suspense fallback={<Plain>{children}</Plain>}>
      <MarkdownImpl components={components}>{children}</MarkdownImpl>
    </Suspense>
  );
}
