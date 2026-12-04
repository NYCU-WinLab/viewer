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
