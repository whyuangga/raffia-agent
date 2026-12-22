import type { MaskedSecret, ToolActivity } from "@raffia/shared";

/** The text with each saved secret replaced by its masked hint */
export function maskText(text: string, masked: MaskedSecret[]): string {
  let out = text;
  for (const m of masked) if (m.find) out = out.split(m.find).join(m.hint);
  return out;
}

function maskDeep(v: unknown, masked: MaskedSecret[]): unknown {
  if (typeof v === "string") return maskText(v, masked);
  if (Array.isArray(v)) return v.map((x) => maskDeep(x, masked));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskDeep(x, masked)]));
  return v;
}

/** A tool row with the secret masked in its arguments and output */
export function maskActivity(a: ToolActivity, masked: MaskedSecret[]): ToolActivity {
  return { ...a, args: maskDeep(a.args, masked) as Record<string, unknown>, ...(a.output !== undefined ? { output: maskText(a.output, masked) } : {}) };
}
