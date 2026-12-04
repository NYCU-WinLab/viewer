// The lab's OCR service (MinerU behind llm.winlab.tw), which reads a PDF
// into one markdown text per page, figures inlined as data: URLs. A paper
// goes in as a job (/v1/ocr/jobs): one GPU serves the whole lab, so the
// job may wait in line. LLM_API_KEY is a member's key that may use
// OCR_MODEL (mineru-standard by default); without it nobody sees the
// article view.

const base = () =>
  (process.env.LLM_URL || "https://llm.winlab.tw").replace(/\/$/, "")
const model = () => process.env.OCR_MODEL || "mineru-standard"

export const ocrReady = () => !!process.env.LLM_API_KEY

/** The most the service takes in one job. */
export const MAX_OCR_BYTES = 10 * 1024 * 1024
export const MAX_OCR_PAGES = 100

export type OcrJob = {
  id: string
  status:
    "queued" | "running" | "completed" | "failed" | "expired" | "cancelled"
  pages: number
  pagesDone: number
  /** Seconds the service asks us to wait before asking again. */
  retryAfter: number
}

export type OcrPage = { index: number; markdown: string }

async function call(path: string, init: RequestInit = {}) {
  const key = process.env.LLM_API_KEY
  if (!key) throw new Error("文章模式還沒設定")
  return fetch(`${base()}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${key}`, ...init.headers },
    // The body is a member's PDF: never let a redirect carry it elsewhere.
    redirect: "error",
    signal: AbortSignal.timeout(60_000),
  })
}

type JobBody = {
  id: string
  status: OcrJob["status"]
  pages: number
  pages_done: number
  retry_after?: number
  error?: string | null
  result?: { pages: OcrPage[] }
}

function job(body: JobBody, retryAfter?: string | null): OcrJob {
  return {
    id: body.id,
    status: body.status,
    pages: Number(body.pages) || 0,
    pagesDone: Number(body.pages_done) || 0,
    retryAfter: Math.min(
      60,
      Math.max(2, Number(retryAfter ?? body.retry_after ?? 5) || 5)
    ),
  }
}

async function failure(response: Response): Promise<never> {
  const body = (await response.json().catch(() => null)) as {
    error?: { message?: string }
  } | null
  throw new Error(
    `OCR ${response.status}: ${body?.error?.message ?? response.statusText}`
  )
}

/** Sends a PDF. Once this returns, the job exists: never send the same
 * paper again, wait for this job. */
export async function submitOcr(pdf: Uint8Array): Promise<OcrJob> {
  const document = `data:application/pdf;base64,${Buffer.from(pdf).toString("base64")}`
  const response = await call("/v1/ocr/jobs", {
    method: "POST",
    headers: { "content-type": "application/json", prefer: "respond-async" },
    body: JSON.stringify({
      model: model(),
      document: { type: "document_url", document_url: document },
    }),
  })
  if (!response.ok) await failure(response)
  return job(
    (await response.json()) as JobBody,
    response.headers.get("retry-after")
  )
}

/** Where a job is; null when the service no longer knows it. */
export async function ocrStatus(id: string): Promise<OcrJob | null> {
  const response = await call(`/v1/ocr/jobs/${encodeURIComponent(id)}`)
  if (response.status === 404) return null
  if (!response.ok) await failure(response)
  return job(
    (await response.json()) as JobBody,
    response.headers.get("retry-after")
  )
}

/** A finished job's pages; null when the service no longer has them. The
 * service keeps them until ocrForget. */
export async function ocrResult(id: string): Promise<OcrPage[] | null> {
  const response = await call(`/v1/ocr/jobs/${encodeURIComponent(id)}/result`)
  if (response.status === 404 || response.status === 410) return null
  if (!response.ok) await failure(response)
  const body = (await response.json()) as { pages: OcrPage[] }
  return body.pages
    .map((page) => ({ index: page.index, markdown: page.markdown }))
    .sort((a, b) => a.index - b.index)
}

/** Tells the service to drop a job's result, once it is stored here. */
export async function ocrForget(id: string) {
  await call(`/v1/ocr/jobs/${encodeURIComponent(id)}`, {
    method: "DELETE",
  }).catch(() => {})
}
