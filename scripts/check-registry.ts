// Fails when a component copied from ui.winlab.tw has fallen behind the
// registry, or was edited here. A fix made there reaches this app only by
// installing the item again: change it in NYCU-WinLab/ui, then run
// `bunx shadcn add @winlab/<item> --overwrite` here.
import { spawnSync } from "node:child_process"
import { readdir } from "node:fs/promises"

/** Blocks from the registry outside components/ui. */
const blocks = [
  "app-shell",
  "confirm-dialog",
  "empty-state",
  "field-list",
  "file-upload",
  "form-dialog",
  "member-combobox",
  "status-page",
  "theme-provider",
]
/** Files in components/ui that are not from the registry. */
const local = new Set(["context-menu"])

const ui = (await readdir("components/ui"))
  .map((name) => name.replace(/\.tsx$/, ""))
  .filter((name) => !local.has(name))
const items = [...ui, ...blocks].map((name) => `@winlab/${name}`)

const run = spawnSync(
  "bunx",
  ["shadcn", "add", ...items, "--dry-run", "--yes"],
  { encoding: "utf8" }
)
const out = run.stdout + run.stderr
if (run.status !== 0) {
  console.error(out)
  process.exit(1)
}
const stale = [...out.matchAll(/~\s+(\S+)\s+overwrite/g)].map((m) => m[1])
if (stale.length) {
  console.error("Behind ui.winlab.tw (or edited here):")
  for (const file of stale) console.error(`  ${file}`)
  console.error("Run: bunx shadcn add " + items.join(" ") + " --overwrite")
  process.exit(1)
}
console.log(`${items.length} registry items, all current`)
