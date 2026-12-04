import { and, eq, isNull, lt, or, type SQL, sql } from "drizzle-orm"
import { z } from "zod"

import { requireAccess } from "@/lib/actions/access"
import { announceChange } from "@/lib/actions/changes"
import { defineAction } from "@/lib/actions/define"
import {
  MAX_DOCUMENT_BYTES,
  pdfFile,
  storeVersion,
} from "@/lib/actions/documents"
import { claudeReady, pickGlossary, translateSection } from "@/lib/anthropic"
import { parseArticle } from "@/lib/article/parse"
import { piecesOf, translatedBlocks } from "@/lib/article/sentences"
import type { Block } from "@/lib/article/types"
import { arxivId, fetchArxiv } from "@/lib/arxiv"
import { db } from "@/lib/db"
import { articles, documents, documentVersions } from "@/lib/db/schema"
import { getDocumentFile, putDocumentFiles } from "@/lib/nextcloud"
import {
  MAX_OCR_BYTES,
  MAX_OCR_PAGES,
  ocrForget,
  ocrReady,
  ocrResult,
  ocrStatus,
  submitOcr,
} from "@/lib/ocr"
import { pdfPages } from "@/lib/pdf"

/** Longest wait for one Nextcloud request of the build, so a hung server
 * cannot hold the article past its lease. */
const NEXTCLOUD_TIMEOUT_MS = 60_000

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
    "One version of a document read as an article: its text in reading order as blocks (heading with level, paragraph with the figures and tables it mentions, figure or table with caption, equation in LaTeX, footnote, reference with its number), each with the PDF page it came from; the Traditional Chinese translation by piece id (a paragraph or footnote sentence by sentence as <block id>.<n>, in the order lib/article/sentences.ts cuts it; a heading or a caption by its block id), and a glossary of the paper's terms with the Chinese name each gets (translationStatus translating while Claude works through the sections). Null until someone runs read_article; status reading while the OCR works, with pagesDone of pages.",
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
    // So does a translation cut short, or one Claude was not set up for.
    if (
      article.status === "ready" &&
      claudeReady() &&
      (article.translationStatus === null ||
        (article.translationStatus === "translating" &&
          isQuiet(article.updatedAt)))
    ) {
      const worker = await claimTranslation(versionId, "quiet")
      if (worker) translate(versionId, worker)
    }
    return {
      status: article.status,
      pagesDone: article.pagesDone,
      pages: article.pages,
      error: article.error,
      blocks: article.blocks ?? [],
      translations: article.translations ?? {},
      glossary: article.glossary ?? [],
      translationStatus: article.translationStatus,
    }
  },
})

export const readArticle = defineAction({
  name: "read_article",
  title: "轉成文章",
  description:
    "Starts reading one version's PDF into an article with the lab's OCR service, then translating it with Claude, the first time; later calls do nothing, unless the last try or part of the translation failed. Takes from seconds to minutes (the OCR serves the whole lab in turn); follow it with get_article.",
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
    // A translation that failed part way finishes the rest.
    else if (row.article?.status === "ready" && claudeReady()) {
      const translator = await claimTranslation(row.versionId, "failed")
      if (translator) translate(row.versionId, translator)
    }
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

/** Takes a ready article's translation, atomically: one never started or
 * whose run went quiet, or one that failed part way. Null when another
 * run holds it. */
async function claimTranslation(versionId: string, from: "quiet" | "failed") {
  const worker = crypto.randomUUID()
  const quiet = new Date(Date.now() - QUIET_SECONDS * 1000)
  const [row] = await db
    .update(articles)
    .set({ worker, translationStatus: "translating", updatedAt: new Date() })
    .where(
      and(
        eq(articles.versionId, versionId),
        eq(articles.status, "ready"),
        from === "failed"
          ? eq(articles.translationStatus, "failed")
          : or(
              isNull(articles.translationStatus),
              and(
                eq(articles.translationStatus, "translating"),
                lt(articles.updatedAt, quiet)
              )
            )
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
        await wait(Math.min(10 * 2 ** errors, 60))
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
    // The document's lock is held while the figures upload, so a delete
    // waits for them and then removes them with the folder; and a delete
    // that came first has taken the row, which ends this run.
    await save({}, false)
    if (images.length)
      await db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${"document:" + run.id}))`
        )
        const [held] = await tx
          .select({ versionId: articles.versionId })
          .from(articles)
          .where(
            and(eq(articles.versionId, versionId), eq(articles.worker, worker))
          )
        if (!held) throw new Lost()
        await putDocumentFiles(run.id, images, NEXTCLOUD_TIMEOUT_MS)
      })
    // The run keeps the article to translate it, when Claude is set up.
    const translating = claudeReady()
    await save({
      status: "ready",
      blocks,
      ocrJob: null,
      worker: translating ? worker : null,
      ...(translating && { translationStatus: "translating" as const }),
      pagesDone: pages.length,
      pages: pages.length,
    })
    // Only now, with the blocks and figures stored, may the service forget.
    await ocrForget(job)
    if (translating) translate(versionId, worker)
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

/** The OCR job to wait for: the one on record, or (only when the run may)
 * a new one.
 *
 * A send whose answer is lost (a timeout, a dropped connection, a server
 * that stopped mid-send) may still have made a job. The service takes no
 * id of ours to find it by, and guessing by time and page count could hand
 * one document another's text, so such a job is left behind: the next try
 * sends the paper again. */
async function jobOf(
  record: string | null,
  run: { id: string; version: number; versionId: string; mayResend: boolean },
  save: (values: Partial<typeof articles.$inferInsert>) => Promise<void>
): Promise<string> {
  if (record) return record
  if (!run.mayResend) throw new Error("轉換中斷了，請再試一次")
  const file = await getDocumentFile(
    run.id,
    pdfFile(run.version),
    NEXTCLOUD_TIMEOUT_MS
  )
  if (!file) throw new Error("找不到 PDF 檔")
  const pdf = new Uint8Array(await file.arrayBuffer())
  if (pdf.byteLength > MAX_OCR_BYTES)
    throw new Error("PDF 超過 10 MB，無法轉成文章")
  const pages = await pdfPages(pdf)
  if (pages > MAX_OCR_PAGES) throw new Error("PDF 超過 100 頁，無法轉成文章")
  await save({ pages })
  const sent = await submitOcr(pdf)
  await save({ ocrJob: sent.id, pages: sent.pages })
  return sent.id
}

/** The pieces to translate (sentences, headings, captions), in sections
 * of about a page and a half: a section breaks at a top heading or when it
 * grows long. References stay in English. */
function sectionsOf(blocks: Block[]) {
  const sections: { id: string; text: string }[][] = [[]]
  let size = 0
  for (const block of translatedBlocks(blocks)) {
    const pieces = piecesOf(block)
    if (!pieces.length) continue
    const top = block.kind === "heading" && block.level <= 1
    if ((top || size > 6000) && sections.at(-1)!.length) {
      sections.push([])
      size = 0
    }
    // A paragraph's sentences stay in one section, read together.
    sections.at(-1)!.push(...pieces)
    for (const piece of pieces) size += piece.text.length
  }
  return sections.filter((section) => section.length)
}

/** Translates an article in the background: a glossary first, so every
 * section names a term the same way, then the sections, a few at a time,
 * each written as soon as it is done. A section already done is skipped,
 * so a restart only finishes the rest. */
function translate(versionId: string, worker: string) {
  const mine = and(
    eq(articles.versionId, versionId),
    eq(articles.worker, worker)
  )
  /** Writes, only while this run holds the article. */
  const update = async (
    values: Partial<
      Omit<typeof articles.$inferInsert, "translations"> & {
        translations: SQL
      }
    >
  ) => {
    const [row] = await db
      .update(articles)
      .set({ ...values, updatedAt: new Date() })
      .where(mine)
      .returning({ versionId: articles.versionId })
    if (!row) throw new Lost()
    await announceChange("read_article").catch(() => {})
  }
  // A section may take Claude a few minutes: keep the hold fresh meanwhile.
  const heartbeat = setInterval(() => {
    db.update(articles)
      .set({ updatedAt: new Date() })
      .where(mine)
      .catch(() => {})
  }, 60_000)
  ;(async () => {
    const [row] = await db
      .select({ article: articles, title: documents.name })
      .from(articles)
      .innerJoin(documentVersions, eq(documentVersions.id, articles.versionId))
      .innerJoin(documents, eq(documents.id, documentVersions.documentId))
      .where(eq(articles.versionId, versionId))
    if (!row?.article.blocks) return
    const { blocks } = row.article
    let glossary = row.article.glossary
    if (!glossary) {
      const sample = blocks
        .map((block) =>
          piecesOf(block)
            .map((piece) => piece.text)
            .join("")
        )
        .filter(Boolean)
        .join("\n\n")
        .slice(0, 30_000)
      glossary = await pickGlossary(`Paper: ${row.title}\n\n${sample}`)
      await update({ glossary })
    }
    const done = row.article.translations ?? {}
    const todo = sectionsOf(blocks)
      .map((section) => section.filter((item) => !done[item.id]))
      .filter((section) => section.length)
    let failed = 0
    const work = async () => {
      for (let section = todo.shift(); section; section = todo.shift()) {
        let patch: Record<string, string> | null = null
        for (let attempt = 0; attempt < 3 && !patch; attempt++)
          patch = await translateSection({
            title: row.title,
            glossary: glossary!,
            items: section,
          }).catch((error: unknown) => {
            console.error("translate section failed", versionId, error)
            return null
          })
        if (!patch) {
          failed++
          continue
        }
        // Sections finish in any order: merge, never overwrite.
        await update({
          translations: sql`coalesce(${articles.translations}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb`,
        })
      }
    }
    await Promise.all([work(), work(), work()])
    await update({
      translationStatus: failed ? "failed" : "ready",
      worker: null,
    })
  })()
    .catch(async (error: unknown) => {
      if (error instanceof Lost) return
      console.error("translate article failed", versionId, error)
      await update({ translationStatus: "failed", worker: null }).catch(
        () => {}
      )
    })
    .finally(() => clearInterval(heartbeat))
}
