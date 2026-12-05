/**
 * Long pages read in parts: the text is cut at paragraph (else line, else word) boundaries into pieces of at most
 * `max` characters, so the agent can ask for part 2, 3 … instead of losing everything after the first cut.
 */
export declare function splitParts(text: string, max: number): string[];
