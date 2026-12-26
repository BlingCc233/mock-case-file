import { defineConfig } from "vite";

// The bundled fonts ship a woff fallback that Chromium never requests; drop it to keep the installer small.
const woff2Only = {
  name: "woff2-only",
  enforce: "pre",
  transform(code, id) {
    if (!/@fontsource.*\.css/.test(id)) return null;
    return code.replace(/,\s*url\([^)]*\.woff\)\s*format\(['"]woff['"]\)/g, "");
  }
};

export default defineConfig({
  base: "./",
  plugins: [woff2Only]
});
