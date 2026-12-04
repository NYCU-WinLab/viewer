// arXiv, where a member's paper comes from when they give its id instead
// of a file. Only arxiv.org is ever fetched: the id is checked against
// arXiv's own formats, and a redirect to any other host is refused.

const host = "arxiv.org"

/** The id in what a member typed: an id ("2310.06825", "2310.06825v2",
 * "cs/0112017", "arXiv:2310.06825") or an abs or pdf link to one. Null when
 * it is neither. */
export function arxivId(input: string): string | null {
  let text = input.trim()
  const link = text.match(
    /^(?:https?:\/\/)?(?:www\.|export\.)?arxiv\.org\/(?:abs|pdf|html)\/(.+?)(?:\.pdf)?\/?(?:[?#].*)?$/i
  )
  if (link) text = link[1]
  text = text.replace(/^arxiv:\s*/i, "")
  if (/^\d{4}\.\d{4,5}(v\d+)?$/.test(text)) return text
  if (/^[a-z-]+(\.[A-Z]{2})?\/\d{7}(v\d+)?$/.test(text)) return text
  return null
}

/** Fetches the paper's PDF and its title. */
export async function fetchArxiv(id: string, maxBytes: number) {
  const [pdf, title] = await Promise.all([
    get(`https://${host}/pdf/${id}`, maxBytes),
    get(`https://${host}/abs/${id}`, 2e6)
      .then((body) => {
        const page = new TextDecoder().decode(body)
        return (
          page.match(
            /<meta\s+name="citation_title"\s+content="([^"]*)"/
          )?.[1] ?? ""
        )
          .replace(/\s+/g, " ")
          .replace(/&amp;/g, "&")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'")
          .trim()
      })
      .catch(() => ""),
  ])
  return { pdf, title: title || id }
}

/** GETs a URL on arxiv.org, following redirects only within it, and stops
 * reading as soon as the body passes maxBytes. */
async function get(url: string, maxBytes: number) {
  for (let hop = 0; hop < 4; hop++) {
    const target = new URL(url)
    if (target.protocol !== "https:" || target.host !== host)
      throw new Error("arXiv 轉到別的網站")
    const response = await fetch(target, {
      redirect: "manual",
      headers: { "user-agent": "WinLab Viewer (viewer.winlab.tw)" },
      signal: AbortSignal.timeout(60_000),
    })
    const next = response.headers.get("location")
    if (response.status >= 300 && response.status < 400 && next) {
      url = new URL(next, target).toString()
      continue
    }
    if (response.status === 404) throw new Error("arXiv 上找不到這篇論文")
    if (!response.ok) throw new Error(`arXiv 回應 ${response.status}`)
    const length = Number(response.headers.get("content-length") ?? 0)
    if (length > maxBytes || !response.body) {
      await response.body?.cancel()
      throw new Error("檔案太大")
    }
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks)
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel()
        throw new Error("檔案太大")
      }
      chunks.push(value)
    }
  }
  throw new Error("arXiv 轉址太多次")
}
