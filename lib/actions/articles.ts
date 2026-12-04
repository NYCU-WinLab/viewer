import { and, eq } from "drizzle-orm"
import { z } from "zod"

import { requireAccess } from "@/lib/actions/access"
import { announceChange } from "@/lib/actions/changes"
import { defineAction } from "@/lib/actions/define"
import {
  MAX_DOCUMENT_BYTES,
  pdfFile,
  storeVersion,
} from "@/lib/actions/documents"
import { parseArticle } from "@/lib/article/parse"
import { arxivId, fetchArxiv } from "@/lib/arxiv"
import { db } from "@/lib/db"
import { articles, documentVersions } from "@/lib/db/schema"
import { getDocumentFile, putDocumentFiles } from "@/lib/nextcloud"
import {
  MAX_OCR_BYTES,
  ocrReady,
  ocrResult,
  ocrStatus,
  submitOcr,
} from "@/lib/ocr"

const id = z.uuid("文件 id 格式不對").transform((value) => value.toLowerCase())
const target = z.object({ id, version: z.number().int().positive() })

/** The image files of a version's article are named after it. */
export const figurePrefix = (version: number) => `v${version}-fig`

export const figureName = /^v(\d+)-fig-\d+\.(jpg|png)$/

export const importArxiv = defineAction({
  name: "import_arxiv",
  title: "從 arXiv 匯入",
  description:
    "Adds a paper from arXiv as a new document: give its id (2310.06825, cs/0112017) or its abs or pdf link. The document is named after the paper's title. Returns the new document's id and version.",
  kind: "mutation",
  input: z.object({ arxiv: z.string().min(1).max(300) }),
  run: async (actor, input) => {
    const paper = arxivId(input.arxiv)
    if (!paper) throw new Error("看不懂這個 arXiv 編號")
    const { pdf, title } = await fetchArxiv(paper, MAX_DOCUMENT_BYTES)
    // The title names the document; the extension tells storeVersion the
    // kind, and the name drops it.
    const name = title.replace(/[\r\n]+/g, " ").slice(0, 200)
    return storeVersion(actor, { body: pdf, fileName: `${name}.pdf` })
  },
})

export const getArticle = defineAction({
  name: "get_article",
  title: "文章",
  description:
    "One version of a document read as an article: its text in reading order as blocks (heading with level, paragraph with the figures and tables it mentions, figure or table with caption, equation in LaTeX, footnote, reference with its number), each with the PDF page it came from. Null until someone runs read_article; status reading while the OCR works, with pagesDone of pages.",
  kind: "query",
  guests: true,
  input: target,
  run: async (actor, input) => {
    await requireAccess(actor, input.id, "view")
    const row = await articleOf(input.id, input.version)
    if (!row?.article) return null
    const { article, versionId } = row
    // A server that restarted mid-read takes the same OCR job up again.
    if (
      article.status === "reading" &&
      !running.has(versionId) &&
      Date.now() - article.updatedAt.getTime() > 30_000
    )
      build(versionId, input.id, input.version)
    return {
      status: article.status,
      pagesDone: article.pagesDone,
      pages: article.pages,
      error: article.error,
      blocks: article.blocks ?? [],
    }
  },
})

export const readArticle = defineAction({
  name: "read_article",
  title: "轉成文章",
  description:
    "Starts reading one version's PDF into an article with the lab's OCR service, the first time; later calls do nothing, unless the last try failed. Takes from seconds to minutes (the OCR serves the whole lab in turn); follow it with get_article.",
  kind: "mutation",
  input: target,
  run: async (actor, input) => {
    await requireAccess(actor, input.id, "view")
    if (!ocrReady()) throw new Error("文章模式還沒設定")
    const row = await articleOf(input.id, input.version)
    if (!row) throw new Error("找不到這個版本")
    if (row.kind !== "pdf") throw new Error("只有 PDF 能轉成文章")
    // One reader starts it: the insert, or the reset of a failed try.
    const [claimed] = await db
      .insert(articles)
      .values({
        versionId: row.versionId,
        status: "reading",
        startedBy: actor.userId,
      })
      .onConflictDoUpdate({
        target: articles.versionId,
        set: {
          status: "reading",
          ocrJob: null,
          pagesDone: 0,
          pages: 0,
          error: null,
          startedBy: actor.userId,
          updatedAt: new Date(),
        },
        setWhere: eq(articles.status, "failed"),
      })
      .returning({ versionId: articles.versionId })
    if (claimed) build(row.versionId, input.id, input.version)
    return { started: Boolean(claimed) }
  },
})

async function articleOf(documentId: string, version: number) {
  const [row] = await db
    .select({
      versionId: documentVersions.id,
      kind: documentVersions.kind,
      article: articles,
    })
    .from(documentVersions)
    .leftJoin(articles, eq(articles.versionId, documentVersions.id))
    .where(
      and(
        eq(documentVersions.documentId, documentId),
        eq(documentVersions.number, version)
      )
    )
  return row
}

/** Versions being read by this server process. */
const running = new Set<string>()

const wait = (seconds: number) =>
  new Promise((resolve) => setTimeout(resolve, seconds * 1000))

/** Reads a version into an article in the background: sends the PDF to
 * the OCR (or picks up the job already sent), waits for it, and stores the
 * blocks and figure images. Every step is announced, so open pages follow. */
function build(versionId: string, documentId: string, version: number) {
  if (running.has(versionId)) return
  running.add(versionId)
  const update = async (values: Partial<typeof articles.$inferInsert>) => {
    await db
      .update(articles)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(articles.versionId, versionId))
    await announceChange("read_article").catch(() => {})
  }
  ;(async () => {
    const [row] = await db
      .select({ ocrJob: articles.ocrJob })
      .from(articles)
      .where(eq(articles.versionId, versionId))
    let job = row?.ocrJob
    if (!job) {
      const file = await getDocumentFile(documentId, pdfFile(version))
      if (!file) throw new Error("找不到 PDF 檔")
      const pdf = new Uint8Array(await file.arrayBuffer())
      if (pdf.byteLength > MAX_OCR_BYTES)
        throw new Error("PDF 超過 10 MB，無法轉成文章")
      const sent = await submitOcr(pdf)
      job = sent.id
      await update({ ocrJob: job, pages: sent.pages })
    }
    for (let errors = 0; ;) {
      const status = await ocrStatus(job).catch((error) => {
        if (++errors > 5) throw error
        return undefined
      })
      if (status === null) throw new Error("OCR 工作不見了，請再試一次")
      if (!status) {
        await wait(10)
        continue
      }
      errors = 0
      if (status.status === "completed") break
      if (status.status !== "queued" && status.status !== "running")
        throw new Error(
          status.status === "expired"
            ? "OCR 排隊太久，請再試一次"
            : "OCR 讀不了這份 PDF"
        )
      await update({ pagesDone: status.pagesDone, pages: status.pages })
      await wait(status.retryAfter)
    }
    const pages = await ocrResult(job)
    if (!pages) throw new Error("OCR 結果不見了，請再試一次")
    const { blocks, images } = parseArticle(pages, figurePrefix(version))
    if (!blocks.length) throw new Error("這份 PDF 讀不出文字")
    if (images.length) await putDocumentFiles(documentId, images)
    await update({
      status: "ready",
      blocks,
      ocrJob: null,
      pagesDone: pages.length,
      pages: pages.length,
    })
  })()
    .catch(async (error: unknown) => {
      console.error("read_article failed", versionId, error)
      const known = error instanceof Error && /[一-鿿]/.test(error.message)
      await update({
        status: "failed",
        ocrJob: null,
        error: known ? error.message : "轉換失敗，請再試一次",
      }).catch(() => {})
    })
    .finally(() => running.delete(versionId))
}
