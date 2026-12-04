import { spawn } from "node:child_process"

/** A PDF's page count, read by pdfinfo (poppler) from stdin. */
export function pdfPages(pdf: Uint8Array) {
  return new Promise<number>((resolve, reject) => {
    const child = spawn("pdfinfo", ["-"], { timeout: 20_000 })
    let out = ""
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()))
    child.on("error", reject)
    child.on("close", (code) => {
      const pages = Number(out.match(/^Pages:\s+(\d+)/m)?.[1])
      if (code === 0 && pages > 0) resolve(pages)
      else reject(new Error("讀不了這份 PDF"))
    })
    // pdfinfo may close stdin early on a bad file.
    child.stdin.on("error", () => {})
    child.stdin.end(Buffer.from(pdf))
  })
}
