// Reads one xlsx or csv file from stdin and writes it as lines of JSON to
// stdout: the workbook first, then each chunk of rows, sheet by sheet. Run
// by lib/sheet/run.ts in its own Node process with a memory cap, so a big
// or broken workbook never stalls the server. Built to sheet-worker.mjs by
// `bun run build`. A file it will not open exits 2 with the reason on
// stderr; anything else exits 1 and says nothing about the file.
import { parseSheet, SheetRefusal } from "@/lib/sheet/parse"

const [kind, name] = process.argv.slice(2)

async function main() {
  if (kind !== "xlsx" && kind !== "csv") process.exit(1)
  const parts: Buffer[] = []
  for await (const part of process.stdin) parts.push(part as Buffer)
  const parsed = parseSheet(kind, new Uint8Array(Buffer.concat(parts)), name)
  const write = (line: string) =>
    new Promise<void>((resolve) => {
      if (process.stdout.write(line + "\n")) resolve()
      else process.stdout.once("drain", () => resolve())
    })
  await write(JSON.stringify(parsed.info))
  for (const sheet of parsed.chunks)
    for (const chunk of sheet) await write(JSON.stringify(chunk))
}

main().catch((error) => {
  if (error instanceof SheetRefusal) {
    process.stderr.write(error.message)
    process.exit(2)
  }
  process.exit(1)
})
