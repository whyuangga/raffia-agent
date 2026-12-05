/** The markdown renderer itself (react-markdown + GFM). Loaded on demand through ./Markdown. */
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

const plugins = [remarkGfm];

export default function MarkdownImpl({ children, components }: { children: string; components?: Components }) {
  return (
    <ReactMarkdown remarkPlugins={plugins} components={components}>
      {children}
    </ReactMarkdown>
  );
}
