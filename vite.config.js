import { fileURLToPath, URL } from "node:url"
import { rm, writeFile } from "node:fs/promises"
import { basename, dirname, join, resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"
import { coopSourceFingerprints } from "./server/tailnet-release.js"

function tailnetBuildSource() {
  let checkout, stage, source
  return {
    name: "coop-tailnet-build-source",
    apply: "build",
    configResolved(config) {
      checkout = config.root
      const output = resolve(checkout, config.build.outDir)
      const folder = dirname(output)
      if (basename(output) === "build" && dirname(folder) === join(checkout, "node_modules") &&
        /^\.coop-release-[a-f0-9-]{36}$/.test(basename(folder))) stage = folder
    },
    async buildStart() {
      if (!stage) return
      await rm(join(stage, "source.json"), { force: true })
      source = await coopSourceFingerprints(checkout)
    },
    async writeBundle() {
      if (!stage) return
      const after = await coopSourceFingerprints(checkout)
      if (source.frontend !== after.frontend || source.backend !== after.backend) {
        throw new Error("Coop changed while this Tailnet build was running. Build again with the latest checkout.")
      }
      await writeFile(join(stage, "source.json"), JSON.stringify(source), { mode: 0o600 })
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), tailnetBuildSource()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: { rollupOptions: { output: { manualChunks: { markdown: ["react-markdown"] } } } },
})
