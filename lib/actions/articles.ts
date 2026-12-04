import { and, eq, inArray, lt } from "drizzle-orm"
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
  MAX_OCR_PAGES,
  OcrRefused,
  ocrForget,
  ocrReady,
  ocrResult,
  ocrStatus,
  recentOcrJobs,
  submitOcr,
} from "@/lib/ocr"
import { pdfPages } from "@/lib/pdf"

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
    // A run that went quiet (its server stopped) is taken over: it waits
    // for the job already sent, and never sends the paper itself.
    if (
      article.status === "reading" &&
      isQuiet(article.updatedAt) &&
      ocrReady()
    ) {
      const worker = await claim(versionId, "reading")
      if (worker) build({ versionId, worker, mayResend: false, ...input })
    }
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
    if (row.size > MAX_OCR_BYTES)
      throw new Error("PDF 超過 10 MB，無法轉成文章")
    const worker = row.article
      ? await claim(row.versionId, "failed", actor.userId)
      : await create(row.versionId, actor.userId)
    if (worker)
      build({ versionId: row.versionId, worker, mayResend: true, ...input })
    return { started: Boolean(worker) }
  },
})

async function articleOf(documentId: string, version: number) {
  const [row] = await db
    .select({
      versionId: documentVersions.id,
      kind: documentVersions.kind,
      size: documentVersions.size,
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

/** How long a run may stay silent before another takes over. Every step
 * of a run (a poll, a send, a download) finishes well within it. */
const QUIET_SECONDS = 180

const isQuiet = (updatedAt: Date) =>
  Date.now() - updatedAt.getTime() > QUIET_SECONDS * 1000

/** The first read of a version; null when another got there first. */
async function create(versionId: string, userId: string) {
  const worker = crypto.randomUUID()
  const [row] = await db
    .insert(articles)
    .values({ versionId, status: "reading", worker, startedBy: userId })
    .onConflictDoNothing()
    .returning({ versionId: articles.versionId })
  return row ? worker : null
}

/** Takes an article over, atomically: a failed one to try again (keeping
 * its OCR job, which may still be good), or a reading one whose run went
 * quiet. Null when another run holds it. */
async function claim(
  versionId: string,
  from: "failed" | "reading",
  userId?: string
) {
  const worker = crypto.randomUUID()
  const [row] = await db
    .update(articles)
    .set({
      status: "reading",
      worker,
      error: null,
      ...(userId && { startedBy: userId }),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(articles.versionId, versionId),
        eq(articles.status, from),
        from === "reading"
          ? lt(articles.updatedAt, new Date(Date.now() - QUIET_SECONDS * 1000))
          : undefined
      )
    )
    .returning({ versionId: articles.versionId })
  return row ? worker : null
}

/** This run no longer holds the article: another took it over, or the
 * document was deleted. It stops without writing. */
class Lost extends Error {}

/** The OCR job is of no more use: the next try must find or send another. */
class JobGone extends Error {}

const wait = (seconds: number) =>
  new Promise((resolve) => setTimeout(resolve, seconds * 1000))

const now = () => Math.floor(Date.now() / 1000)

/** Seconds after sending in which the service may still make the job: the
 * send's own timeout, and some slack. */
const SEND_WINDOW = 90

/** Reads a version into an article in the background: sends the PDF to
 * the OCR (or picks up the job already sent), waits for it, and stores the
 * blocks and figure images. It writes only while it holds the article, so
 * two runs never both send or both publish. */
function build(run: {
  versionId: string
  id: string
  version: number
  worker: string
  /** False when taking over a quiet run: never send the paper again. */
  mayResend: boolean
}) {
  const { versionId, worker } = run
  /** Writes, only while this run holds the article; announces when told. */
  const save = async (
    values: Partial<typeof articles.$inferInsert>,
    announce = true
  ) => {
    const [row] = await db
      .update(articles)
      .set({ ...values, updatedAt: new Date() })
      .where(
        and(eq(articles.versionId, versionId), eq(articles.worker, worker))
      )
      .returning({ versionId: articles.versionId })
    if (!row) throw new Lost()
    if (announce) await announceChange("read_article").catch(() => {})
  }
  ;(async () => {
    const [row] = await db
      .select({ ocrJob: articles.ocrJob })
      .from(articles)
      .where(eq(articles.versionId, versionId))
    const job = await jobOf(row?.ocrJob ?? null, run, save)
    let pagesDone = -1
    for (let errors = 0; ;) {
      let status: Awaited<ReturnType<typeof ocrStatus>> | undefined
      try {
        status = await ocrStatus(job)
        errors = 0
      } catch (error) {
        // The service may be busy or restarting: back off, keep the job.
        if (++errors > 8) throw error
        await save({}, false)
        await wait(Math.min(10 * 2 ** errors, 120))
        continue
      }
      if (status === null) throw new JobGone("OCR 工作不見了，請再試一次")
      if (status.status === "completed") break
      if (status.status !== "queued" && status.status !== "running")
        throw new JobGone(
          status.status === "expired"
            ? "OCR 排隊太久，請再試一次"
            : "OCR 讀不了這份 PDF"
        )
      await save(
        { pagesDone: status.pagesDone, pages: status.pages },
        status.pagesDone !== pagesDone
      )
      pagesDone = status.pagesDone
      await wait(status.retryAfter)
    }
    const pages = await ocrResult(job)
    if (!pages) throw new JobGone("OCR 結果不見了，請再試一次")
    const { blocks, images } = parseArticle(pages, figurePrefix(run.version))
    if (!blocks.length) throw new Error("這份 PDF 讀不出文字")
    // Still ours, and the document still there, right before writing files.
    await save({}, false)
    if (images.length) await putDocumentFiles(run.id, images)
    await save({
      status: "ready",
      blocks,
      ocrJob: null,
      worker: null,
      pagesDone: pages.length,
      pages: pages.length,
    })
    // Only now, with the blocks and figures stored, may the service forget.
    await ocrForget(job)
  })().catch(async (error: unknown) => {
    if (error instanceof Lost) return
    console.error("read_article failed", versionId, error)
    const known = error instanceof Error && /[一-鿿]/.test(error.message)
    await save({
      status: "failed",
      worker: null,
      // A job that may still be good is kept, so the next try waits for
      // it instead of sending the paper again.
      ...(error instanceof JobGone && { ocrJob: null }),
      error: known ? error.message : "轉換失敗，請再試一次",
    }).catch(() => {})
  })
}

/** The OCR job to wait for: the one on record, the one a lost send made,
 * or (only when the run may) a new one. */
async function jobOf(
  record: string | null,
  run: { id: string; version: number; versionId: string; mayResend: boolean },
  save: (values: Partial<typeof articles.$inferInsert>) => Promise<void>
): Promise<string> {
  const sending = record?.match(/^sending:(\d+):(\d+)$/)
  if (record && !sending) return record
  if (sending) {
    const found = await findSent(Number(sending[1]), Number(sending[2]), save)
    if (found) {
      await save({ ocrJob: found })
      return found
    }
    // The service made no job: the paper never arrived.
    await save({ ocrJob: null })
  }
  if (!run.mayResend) throw new Error("轉換中斷了，請再試一次")
  const file = await getDocumentFile(run.id, pdfFile(run.version))
  if (!file) throw new Error("找不到 PDF 檔")
  const pdf = new Uint8Array(await file.arrayBuffer())
  if (pdf.byteLength > MAX_OCR_BYTES)
    throw new Error("PDF 超過 10 MB，無法轉成文章")
  const pages = await pdfPages(pdf)
  if (pages > MAX_OCR_PAGES) throw new Error("PDF 超過 100 頁，無法轉成文章")
  const sentAt = now()
  // Written before sending: a server that stops mid-send leaves this
  // mark, and the next run looks for the job instead of sending again.
  await save({ ocrJob: `sending:${sentAt}:${pages}`, pages })
  try {
    const sent = await submitOcr(pdf)
    await save({ ocrJob: sent.id, pages: sent.pages })
    return sent.id
  } catch (error) {
    if (error instanceof OcrRefused) {
      await save({ ocrJob: null })
      throw error
    }
    // The answer was lost: the job may exist all the same.
    const found = await findSent(sentAt, pages, save)
    if (!found) {
      await save({ ocrJob: null })
      throw error
    }
    await save({ ocrJob: found })
    return found
  }
}

/** The job a send at `sentAt` made, from the service's list of our jobs:
 * the one made in the send's window, with the paper's page count, that no
 * other article holds. Waits out the window first, so a send still in
 * flight is seen. Null when there is none; throws when it cannot tell. */
async function findSent(
  sentAt: number,
  pages: number,
  save: (values: Partial<typeof articles.$inferInsert>) => Promise<void>
) {
  while (now() < sentAt + SEND_WINDOW) {
    await save({})
    await wait(Math.min(30, sentAt + SEND_WINDOW - now() + 1))
  }
  const jobs = (await recentOcrJobs(sentAt - 2)).filter(
    (job) => job.createdAt <= sentAt + SEND_WINDOW && job.pages === pages
  )
  if (!jobs.length) return null
  const taken = await db
    .select({ ocrJob: articles.ocrJob })
    .from(articles)
    .where(
      inArray(
        articles.ocrJob,
        jobs.map((job) => job.id)
      )
    )
  const free = jobs.filter((job) => !taken.some((row) => row.ocrJob === job.id))
  if (!free.length) return null
  if (free.length > 1) throw new JobGone("找不到送出的 OCR 工作，請再試一次")
  return free[0].id
}
