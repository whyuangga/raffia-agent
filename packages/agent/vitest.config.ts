import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    server: {
      deps: {
        // Plugin code loaded at runtime (temp folders standing in for user plugin dirs) must go
        // through Node's native loader, exactly like production, so Raffia's resolve hook applies.
        external: [/raffia-local-/],
      },
    },
  },
});
