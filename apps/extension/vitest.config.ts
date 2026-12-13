import { defineConfig } from 'vitest/config';

// Unit tests cover pure DOM/offset logic and import modules by relative path, so they
// need jsdom only, not the WXT runtime. Layout-dependent behaviour (underline
// positions) is covered by the Playwright test instead: jsdom has no layout engine.
export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['tests/unit/**/*.test.{ts,tsx}'],
  },
});
