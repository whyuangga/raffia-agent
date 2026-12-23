/**
 * Local LLM server presets & tool-calling capability heuristics (#25).
 * Shared between the agent server (local port/LAN discovery) and the web UI (badges in Models & ModelSelector).
 */

export interface LocalServerProbe {
  id: string;
  name: string;
  port: number;
  /** Path appended to http://host:port for OpenAI-compatible chat/models */
  basePath: string;
}

export const LOCAL_SERVER_PROBES: readonly LocalServerProbe[] = [
  { id: "ollama", name: "Ollama", port: 11434, basePath: "/v1" },
  { id: "lmstudio", name: "LM Studio", port: 1234, basePath: "/v1" },
  { id: "llamacpp", name: "llama.cpp / LocalAI", port: 8080, basePath: "/v1" },
  { id: "jan", name: "Jan", port: 1337, basePath: "/v1" },
  { id: "vllm", name: "vLLM", port: 8000, basePath: "/v1" },
];

export interface LocalServerInfo {
  id: string;
  name: string;
  kind: string;
  host: string;
  port: number;
  baseUrl: string;
  models: string[];
  /** Subset of `models` that do not support tool / function calling */
  noTools: string[];
  /** Matching baseUrl already exists in Settings → Models */
  alreadyAdded?: boolean;
}

/**
 * Models known NOT to support OpenAI-style tool / function calling:
 * embeddings, rerankers, speech/audio models, raw `-base` checkpoints, and early/tiny vision-only or code-completion models.
 * Kept conservative so tool-capable models are never falsely flagged; never blocks selecting the model.
 */
const NO_TOOLS_PATTERNS: readonly RegExp[] = [
  /(?:^|[/:_-])(embed|embedding|embeddings|nomic-embed|mxbai-embed|snowflake-arctic-embed|all-minilm|rerank|reranker|whisper|tts)(?:[/:_.-]|$)/i,
  /(?:^|[/:])(bge|e5|gte)-[a-z0-9._-]+/i,
  /-base(?::|$)/i,
  /(?:^|[/:])(tinyllama|codellama|starcoder|starcoder2|codegemma|phi-1|phi-2|llava|bakllava|moondream)(?:[:_-]|$)/i,
  /(?:^|[/:])gemma:(?:2b|7b)(?:$|-)/i,
  /(?:^|[/:])deepseek-r1:(?:1\.5b|7b|8b|14b|32b|70b)(?:$|-)/i,
];

/**
 * Whether `modelId` likely supports tool calls (reading/editing files, shell, browser).
 * `explicitNoTools` comes from server metadata when available (e.g. Ollama `/api/show` capabilities).
 */
export function modelSupportsTools(modelId: string, explicitNoTools?: readonly string[]): boolean {
  const clean = modelId.trim();
  if (!clean) return true;
  if (explicitNoTools?.some((m) => m.toLowerCase() === clean.toLowerCase())) return false;
  return !NO_TOOLS_PATTERNS.some((re) => re.test(clean));
}
