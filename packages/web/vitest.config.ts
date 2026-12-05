import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config";

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      // The English dictionary is loaded on demand in the app; tests switch languages synchronously
      setupFiles: ["./tests/setup.ts"],
    },
  })
);
