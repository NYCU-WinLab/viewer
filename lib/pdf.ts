import { spawn } from "node:child_process"

/** A PDF's page count, read by pdfinfo (poppler) from stdin. */
export function pdfPages(pdf: Uint8Array) {
  return new Promise<number>((resolve, reject) => {
    const child = spawn("pdfinfo", ["-"], {
      timeout: 20_000,
      stdio: ["pipe", "pipe", "ignore"],
    })
    let out = ""
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()))
    child.on("error", reject)
    child.on("close", (code) => {
      // The last Pages line: a title or subject may hold a line break and
      // a fake one, but they all come before the real count.
      const pages = Number([...out.matchAll(/^Pages:\s+(\d+)$/gm)].at(-1)?.[1])
      if (code === 0 && pages > 0) resolve(pages)
      else reject(new Error("讀不了這份 PDF"))
    })
    // pdfinfo may close stdin early on a bad file.
    child.stdin.on("error", () => {})
    child.stdin.end(Buffer.from(pdf))
  })
}

/** The plain text of pages first to last (1-based), one string per page,
 * read by pdftotext (poppler) from stdin. No OCR: a scanned page is empty. */
export function pdfText(pdf: Uint8Array, first: number, last: number) {
  return new Promise<string[]>((resolve, reject) => {
    const child = spawn(
      "pdftotext",
      ["-enc", "UTF-8", "-f", String(first), "-l", String(last), "-", "-"],
      { timeout: 60_000, stdio: ["pipe", "pipe", "ignore"] }
    )
    const chunks: Buffer[] = []
    let size = 0
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.byteLength
      // Far past any page cap: stop a runaway file early.
      if (size > 64 * 1024 * 1024) child.kill()
      else chunks.push(chunk)
    })
    child.on("error", reject)
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error("讀不了這份 PDF"))
      // pdftotext ends every page with a form feed.
      const pages = Buffer.concat(chunks).toString("utf8").split("\f")
      if (pages.at(-1) === "") pages.pop()
      resolve(pages)
    })
    child.stdin.on("error", () => {})
    child.stdin.end(Buffer.from(pdf))
  })
}
