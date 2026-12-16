// Fails when a component copied from ui.winlab.tw, or a base token in
// app/globals.css, has fallen behind the registry, or was edited here. A fix
// made there reaches this app only by installing the item again: change it in
// NYCU-WinLab/ui, then run `bunx shadcn add @winlab/<item> --overwrite` here.
// Tokens are copied by hand, so this app's own ones stay.
import { spawnSync } from "node:child_process"
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"

import postcss, { type Container } from "postcss"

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
let failed = false
const stale = [...out.matchAll(/~\s+(\S+)\s+overwrite/g)].map((m) => m[1])
if (stale.length) {
  console.error("Behind ui.winlab.tw (or edited here):")
  for (const file of stale) console.error(`  ${file}`)
  console.error("Run: bunx shadcn add " + items.join(" ") + " --overwrite")
  failed = true
}

// The base: its tokens and CSS against app/globals.css. A declaration is
// keyed by where it stands, such as ":root | --radius".
type Css = { [key: string]: string | Css }
type Base = { cssVars: Record<"theme" | "light" | "dark", Css>; css: Css }

const baseUrl = "https://ui.winlab.tw/r/base.json"
const response = await fetch(baseUrl)
if (!response.ok) throw new Error(`${baseUrl}: ${response.status}`)
const base = (await response.json()) as Base

const tidy = (text: string) => text.replace(/\s+/g, " ").trim()
const keyOf = (path: string[], name: string) => [...path, name].join(" | ")

function* declared(
  css: Css,
  path: string[]
): Generator<[string[], string, string]> {
  for (const [name, value] of Object.entries(css)) {
    if (typeof value === "string") yield [path, name, tidy(value)]
    else if (Object.keys(value).length === 0) yield [path, tidy(name), ""]
    else yield* declared(value, [...path, tidy(name)])
  }
}
const tokens = (vars: Css) =>
  Object.fromEntries(Object.entries(vars).map(([k, v]) => [`--${k}`, v]))

const here = new Map<string, string>()
function read(container: Container, path: string[]) {
  container.each((node) => {
    if (node.type === "decl") {
      const value = node.important ? `${node.value} !important` : node.value
      here.set(keyOf(path, node.prop), tidy(value))
    } else if (node.type === "rule") {
      read(node, [...path, tidy(node.selector)])
    } else if (node.type === "atrule") {
      const name = tidy(`@${node.name} ${node.params}`)
      if (!node.nodes) here.set(keyOf(path, name), "")
      else read(node, [...path, name === "@theme inline" ? "@theme" : name])
    }
  })
}
const globals = await readFile("app/globals.css", "utf8")
read(postcss.parse(globals), [])

let code = ""
for (const root of ["app", "components", "lib"]) {
  for (const name of await readdir(root, { recursive: true })) {
    if (/\.tsx?$/.test(name)) code += await readFile(join(root, name), "utf8")
  }
}

/** Whether this app needs a base declaration it does not have. */
function used(path: string[], name: string) {
  const escape = (text: string) => text.replace(/[^\w-]/g, "\\$&")
  const find = (pattern: string, text: string) =>
    new RegExp(`${pattern}(?![\\w-])`).test(text)
  const [kind, own] = path[0]?.split(" ") ?? []
  if (kind === "@utility") return find(`(?<![\\w-])${escape(own)}`, code)
  if (kind === "@keyframes") {
    return find(`animation(?:-name)?:[^;]*(?<![\\w-])${escape(own)}`, globals)
  }
  // Rules on elements and slots have no name to look for: always needed.
  if (!["@theme", ":root", ".dark"].includes(kind)) return true
  if (path.length > 1 || name.endsWith("-*")) return true
  // --text-body--line-height comes with --text-body.
  const token = name.replace(/(?<=\w)--.*$/, "")
  if (find(`${escape(token)}(?!\\s*:)`, globals + code)) return true
  if (kind !== "@theme") return false
  // --spacing-edge is pb-edge, --radius-menu is rounded-t-menu, but
  // --leading-read is only leading-read.
  const scale = token.match(/^--(?:spacing|color|radius)-(.+)$/)
  return scale
    ? find(`[a-z]-${escape(scale[1])}`, code)
    : find(`(?<![\\w-])${escape(token.slice(2))}`, code)
}

const drift: string[] = []
let compared = 0
for (const [path, name, value] of [
  ...declared(tokens(base.cssVars.theme), ["@theme"]),
  ...declared(tokens(base.cssVars.light), [":root"]),
  ...declared(tokens(base.cssVars.dark), [".dark"]),
  ...declared(base.css, []),
]) {
  const key = keyOf(path, name)
  const mine = here.get(key)
  if (mine === undefined && !used(path, name)) continue
  compared++
  if (mine === undefined)
    drift.push(`${key}: missing, the base has ${value || "it"}`)
  else if (mine !== value) drift.push(`${key}: ${mine}, the base has ${value}`)
}
if (drift.length) {
  console.error("app/globals.css differs from the ui.winlab.tw base:")
  for (const line of drift) console.error(`  ${line}`)
  console.error(`Copy these values from ${baseUrl}`)
  failed = true
}

if (failed) process.exit(1)
console.log(
  `${items.length} registry items and ${compared} base declarations, all current`
)
