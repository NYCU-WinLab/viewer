import { defineConfig, globalIgnores } from "eslint/config"
import nextVitals from "eslint-config-next/core-web-vitals"
import nextTs from "eslint-config-next/typescript"

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // pdf.js assets, copied in by scripts/copy-pdfjs.ts.
    "public/pdfjs/**",
    // The Nextcloud app's build output and its own dependencies.
    "nextcloud/node_modules/**",
    "nextcloud/winlab_viewer/js/**",
    // scripts/sheet-worker.ts, bundled by `bun run build`.
    "sheet-worker.mjs",
  ]),
])

export default eslintConfig
