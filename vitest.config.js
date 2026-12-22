import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/unit/**/*.test.js"],
    environment: "jsdom",
    globals: false,
    reporters: ["default"],
    testTimeout: 20000,
  },
});
