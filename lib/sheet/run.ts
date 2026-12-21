import { spawn } from "node:child_process"
import { join } from "node:path"

import type { WorkbookInfo } from "@/lib/sheet/parse"
import { SheetRefusal } from "@/lib/sheet/parse"

// Runs scripts/sheet-worker.ts (built to sheet-worker.mjs beside the server)
// on one file. One at a time: a 100,000-row workbook takes about 2 s and
// 500 MB, and the machine is small. Chunks come back as the JSON text the
// worker wrote, ready to store.

const WORKER = () =>
  process.env.SHEET_WORKER ?? join(process.cwd(), "sheet-worker.mjs")
const TIMEOUT_MS = 90_000
const MEMORY_MB = 1_536

let queue: Promise<unknown> = Promise.resolve()

export type ReadWorkbook = { info: WorkbookInfo; chunks: string[][] }

export function readWorkbook(
  kind: "xlsx" | "csv",
  body: Uint8Array,
  name: string
): Promise<ReadWorkbook> {
  const run = queue.then(() => work(kind, body, name))
  queue = run.catch(() => {})
  return run
}

function work(kind: "xlsx" | "csv", body: Uint8Array, name: string) {
  return new Promise<ReadWorkbook>((resolve, reject) => {
    // Arguments built apart from the call: Turbopack takes a literal
    // `spawn("node", [...])` for a script to bundle.
    const args = [`--max-old-space-size=${MEMORY_MB}`, WORKER(), kind, name]
    const child = spawn(/* turbopackIgnore: true */ "node", args, {
      timeout: TIMEOUT_MS,
      stdio: ["pipe", "pipe", "pipe"],
    })
    const out: Buffer[] = []
    const err: Buffer[] = []
    child.stdout.on("data", (part: Buffer) => out.push(part))
    child.stderr.on("data", (part: Buffer) => err.push(part))
    child.on("error", () => reject(new Error("試算表讀取程式無法啟動")))
    child.on("close", (code, signal) => {
      if (code === 2)
        return reject(
          new SheetRefusal(Buffer.concat(err).toString("utf8").slice(0, 200))
        )
      if (code !== 0)
        return reject(
          new SheetRefusal(
            signal
              ? "這個試算表太大或太複雜，Viewer 打不開"
              : "讀不出這個試算表"
          )
        )
      const lines = Buffer.concat(out).toString("utf8").split("\n")
      const info = JSON.parse(lines[0]) as WorkbookInfo
      let at = 1
      const chunks = info.sheets.map((sheet) =>
        Array.from({ length: sheet.chunks }, () => lines[at++])
      )
      resolve({ info, chunks })
    })
    child.stdin.on("error", () => {})
    child.stdin.end(Buffer.from(body))
  })
}
