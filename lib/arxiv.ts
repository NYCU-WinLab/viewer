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
    get(
      `https://export.${host}/api/query?id_list=${encodeURIComponent(id)}`,
      1e6
    )
      .then((body) => {
        const feed = new TextDecoder().decode(body)
        const entry = feed.split("<entry>")[1] ?? ""
        return (entry.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? "")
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

/** GETs a URL on arXiv, following redirects only within arXiv. */
async function get(url: string, maxBytes: number) {
  for (let hop = 0; hop < 4; hop++) {
    const target = new URL(url)
    if (
      target.protocol !== "https:" ||
      (target.hostname !== host && !target.hostname.endsWith(`.${host}`))
    )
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
    if (length > maxBytes) throw new Error("檔案太大")
    const body = new Uint8Array(await response.arrayBuffer())
    if (body.byteLength > maxBytes) throw new Error("檔案太大")
    return body
  }
  throw new Error("arXiv 轉址太多次")
}
