import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  // The scrapers are their own package, with their own dependencies and tests.
  test: { exclude: [...configDefaults.exclude, 'scrapers/**'] },
});
