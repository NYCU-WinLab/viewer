// Document files live in Nextcloud (WebDAV), under one folder of one
// account: <NEXTCLOUD_ROOT>/<document id>/<file>. The account may hold
// other apps' files, so nothing here ever reaches outside that folder.

function config() {
  const url = process.env.NEXTCLOUD_URL
  const user = process.env.NEXTCLOUD_USER
  const password = process.env.NEXTCLOUD_APP_PASSWORD
  const root = process.env.NEXTCLOUD_ROOT || "viewer"
  if (!url || !user || !password) throw new Error("Nextcloud 沒有設定")
  // Plain folder names only: nothing that reads as URL syntax or climbs up.
  if (
    !/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(root) ||
    root.split("/").some((part) => part === "." || part === "..")
  )
    throw new Error(`Bad NEXTCLOUD_ROOT: ${root}`)
  return {
    base: `${url.replace(/\/$/, "")}/remote.php/dav/files/${encodeURIComponent(user)}/${root}`,
    authorization: `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`,
  }
}

const segment = /^[A-Za-z0-9._-]+$/

/** The folder of one document, or a file in it. Rejects anything that
 * could climb out of the root folder. */
function path(documentId: string, file?: string) {
  if (!segment.test(documentId) || (file !== undefined && !segment.test(file)))
    throw new Error(`Bad Nextcloud path: ${documentId}/${file ?? ""}`)
  const { base } = config()
  return file ? `${base}/${documentId}/${file}` : `${base}/${documentId}/`
}

async function dav(method: string, url: string, init: RequestInit = {}) {
  return fetch(url, {
    ...init,
    method,
    headers: { authorization: config().authorization, ...init.headers },
  })
}

/** Aborts the request, body included, after timeoutMs; none when unset. */
const signalOf = (timeoutMs?: number): RequestInit =>
  timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}

function fail(action: string, response: Response): never {
  throw new Error(`Nextcloud ${action} failed: ${response.status}`)
}

/** Stores files of one document, creating its folder first. Up to 6 at
 * once (a sheet has dozens of chunks), each in the order given: the first
 * file starts first and the last starts last. */
export async function putDocumentFiles(
  documentId: string,
  files: { name: string; body: Uint8Array; type: string }[],
  timeoutMs?: number
) {
  const folder = await dav("MKCOL", path(documentId), signalOf(timeoutMs))
  // 405: the folder is already there.
  if (!folder.ok && folder.status !== 405) fail("MKCOL", folder)
  const put = async (file: (typeof files)[number]) => {
    const response = await dav("PUT", path(documentId, file.name), {
      body: file.body as BodyInit,
      headers: { "content-type": file.type },
      ...signalOf(timeoutMs),
    })
    if (!response.ok) fail("PUT", response)
  }
  // The last file marks the set complete, so it waits for the others.
  const [last, ...rest] = [...files].reverse()
  let next = rest.length - 1
  const lane = async () => {
    while (next >= 0) await put(rest[next--])
  }
  await Promise.all(Array.from({ length: Math.min(6, rest.length) }, lane))
  if (last) await put(last)
}

/** Streams one file, or null when it is not there. */
export async function getDocumentFile(
  documentId: string,
  file: string,
  timeoutMs?: number
) {
  const response = await dav("GET", path(documentId, file), signalOf(timeoutMs))
  if (response.status === 404) return null
  if (!response.ok) fail("GET", response)
  return response
}

/** Deletes the document's folder with every file in it. */
export async function deleteDocumentFiles(documentId: string) {
  const response = await dav("DELETE", path(documentId))
  if (!response.ok && response.status !== 404) fail("DELETE", response)
}

// A member's own files, through Nextcloud's OAuth 2 app: the viewer is an
// OAuth client (NEXTCLOUD_OAUTH_CLIENT_ID and _SECRET, made with
// `occ oauth2:add-client`), each member authorizes it once, and their
// token reads only what they can read. Paths are relative to the member's
// own files, "/" being the top.

function oauth() {
  const url = process.env.NEXTCLOUD_URL
  const clientId = process.env.NEXTCLOUD_OAUTH_CLIENT_ID
  const clientSecret = process.env.NEXTCLOUD_OAUTH_CLIENT_SECRET
  const site = process.env.BETTER_AUTH_URL
  if (!url || !clientId || !clientSecret || !site)
    throw new Error("Nextcloud 連結還沒設定")
  return {
    base: url.replace(/\/$/, ""),
    clientId,
    clientSecret,
    redirectUri: `${site.replace(/\/$/, "")}/nextcloud/callback`,
  }
}

export const canLinkNextcloud = () =>
  !!process.env.NEXTCLOUD_OAUTH_CLIENT_ID &&
  !!process.env.NEXTCLOUD_OAUTH_CLIENT_SECRET

/** Where to send the member to authorize the viewer. */
export function authorizeUrl(state: string) {
  const { base, clientId, redirectUri } = oauth()
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    state,
  })
  return `${base}/apps/oauth2/authorize?${query}`
}

/** A date from WebDAV as ISO text; a missing or odd one becomes epoch, so
 * one entry cannot fail the whole folder. */
function lastModified(text: string) {
  const date = new Date(text)
  return (Number.isNaN(date.getTime()) ? new Date(0) : date).toISOString()
}

/** Nextcloud refused a refresh token: the link is gone for good (revoked,
 * or already rotated), unlike a timeout or a server error. */
export class TokenRevoked extends Error {
  constructor(message = "Nextcloud 連結已失效，請重新連結") {
    super(message)
  }
}

/** The cookie that carries the OAuth state. On an https site a __Host-
 * cookie, which another *.winlab.tw site cannot set for this host. */
export function stateCookie() {
  const secure = (process.env.BETTER_AUTH_URL ?? "").startsWith("https://")
  return {
    name: secure ? "__Host-nextcloud_state" : "nextcloud_state",
    options: {
      httpOnly: true,
      secure,
      sameSite: "lax" as const,
      path: "/",
    },
  }
}

export type NextcloudToken = {
  accessToken: string
  refreshToken: string
  expiresAt: Date
  user: string
}

async function token(params: Record<string, string>): Promise<NextcloudToken> {
  const { base, clientId, clientSecret, redirectUri } = oauth()
  const response = await fetch(`${base}/apps/oauth2/api/v1/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      ...params,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
    }),
    signal: AbortSignal.timeout(15_000),
  })
  if (response.status === 400 || response.status === 401) {
    // Nextcloud answers invalid_request (or invalid_grant) for a code or
    // refresh token it does not know; invalid_client is the viewer's own
    // configuration, which must not unlink anyone.
    const answer = (await response.json().catch(() => null)) as {
      error?: string
    } | null
    if (answer?.error !== "invalid_client")
      throw new TokenRevoked(`Nextcloud token failed: ${response.status}`)
  }
  if (!response.ok) fail("token", response)
  const body = (await response.json()) as {
    access_token?: string
    refresh_token?: string
    expires_in?: number
    user_id?: string
  }
  if (!body.access_token || !body.refresh_token || !body.user_id)
    throw new Error("Nextcloud token answer is missing fields")
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    // A minute early, so a token is never used in its last seconds.
    expiresAt: new Date(Date.now() + ((body.expires_in ?? 3600) - 60) * 1000),
    user: body.user_id,
  }
}

export const exchangeCode = (code: string) =>
  token({ grant_type: "authorization_code", code })

export const refreshToken = (refresh: string) =>
  token({ grant_type: "refresh_token", refresh_token: refresh })

/** A path in the member's files, as URL segments; refuses anything that
 * climbs up or is not plain text. */
function memberPath(path: string) {
  if (
    path.length > 2000 ||
    /[\u0000-\u001f\u007f\\]/.test(path) ||
    !path.startsWith("/")
  )
    throw new Error("路徑不對")
  const parts = path.split("/").filter(Boolean)
  if (parts.some((part) => part === "." || part === ".."))
    throw new Error("路徑不對")
  return parts.map(encodeURIComponent).join("/")
}

function memberUrl(user: string, path: string) {
  const { base } = oauth()
  const rest = memberPath(path)
  return `${base}/remote.php/dav/files/${encodeURIComponent(user)}/${rest}`
}

/** The only methods a member's token may send. Nextcloud's OAuth tokens
 * are not scoped, so the token itself could write: reading only is
 * enforced here, and lib/nextcloud.test.ts fails when the token is used
 * anywhere else. */
export const MEMBER_METHODS = ["GET", "PROPFIND", "SEARCH"] as const
export type MemberMethod = (typeof MEMBER_METHODS)[number]

/** Every request made with a member's token goes through here. */
export function memberFetch(
  token: NextcloudToken,
  method: MemberMethod,
  url: string,
  init: {
    headers?: Record<string, string>
    body?: string
    signal?: AbortSignal
  } = {}
) {
  if (!(MEMBER_METHODS as readonly string[]).includes(method))
    throw new Error(`Nextcloud method not allowed: ${method}`)
  if (!url.startsWith(`${oauth().base}/remote.php/dav/`))
    throw new Error("Nextcloud URL not allowed")
  return fetch(url, {
    method,
    body: init.body,
    signal: init.signal ?? AbortSignal.timeout(15_000),
    // A redirect could carry the token somewhere else.
    redirect: "error",
    // The URL holds the member's path: never a span (see instrumentation.ts).
    opentelemetry: { ignore: true },
    headers: { ...init.headers, authorization: `Bearer ${token.accessToken}` },
  })
}

export type NextcloudEntry = {
  name: string
  path: string
  folder: boolean
  size: number
  modified: string
  type: string
  /** Nextcloud's id of the file, stable across renames and shares. */
  fileId: string
  etag: string
}

const tag = (xml: string, name: string) =>
  new RegExp(
    `<(?:\\w+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${name}>`
  ).exec(xml)?.[1] ?? ""

const unescapeXml = (text: string) =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")

const escapeXml = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")

const PROP_LIST = `<d:resourcetype/><d:getcontentlength/><d:getlastmodified/><d:getcontenttype/><d:getetag/><oc:fileid/><oc:size/>`
const PROPS = `<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:prop>${PROP_LIST}</d:prop></d:propfind>`

/** The entries of a multistatus answer, with paths relative to the
 * member's files ("/" the top). Entries outside them are skipped. */
function entriesOf(xml: string, user: string): NextcloudEntry[] {
  const prefix = `/remote.php/dav/files/${user}`
  const entries: NextcloudEntry[] = []
  for (const block of xml.split(/<\/(?:\w+:)?response>/)) {
    const raw = tag(block, "href")
    if (!raw) continue
    let href: string
    try {
      href = decodeURIComponent(unescapeXml(raw))
    } catch {
      continue
    }
    const at = href.indexOf(prefix)
    if (at < 0) continue
    const own = href.slice(at + prefix.length)
    if (own && !own.startsWith("/")) continue
    const clean = own.replace(/\/$/, "") || "/"
    const folder = /<(?:\w+:)?collection\s*\/>/.test(tag(block, "resourcetype"))
    entries.push({
      name: clean === "/" ? "/" : (clean.split("/").pop() ?? clean),
      path: clean,
      folder,
      // oc:size is a folder's total; getcontentlength only a file's.
      size:
        Number(tag(block, "getcontentlength")) ||
        Number(tag(block, "size")) ||
        0,
      modified: lastModified(tag(block, "getlastmodified")),
      type: folder ? "" : tag(block, "getcontenttype"),
      fileId: tag(block, "fileid"),
      etag: unescapeXml(tag(block, "getetag")).replace(/"/g, ""),
    })
  }
  return entries
}

/** One file or folder of the member's by path, or null when they cannot
 * reach it. */
export async function memberStat(
  token: NextcloudToken,
  path: string
): Promise<NextcloudEntry | null> {
  const response = await memberFetch(
    token,
    "PROPFIND",
    memberUrl(token.user, path),
    {
      headers: { depth: "0", "content-type": "application/xml" },
      body: PROPS,
    }
  )
  if (response.status === 401) throw new TokenRevoked()
  if (response.status === 404) return null
  if (!response.ok) fail("PROPFIND", response)
  return entriesOf(await response.text(), token.user)[0] ?? null
}

/** One file of the member's: its Nextcloud id and ETag, without the
 * content, to tell whether it changed since the last import. */
export async function memberFileInfo(token: NextcloudToken, path: string) {
  const entry = await memberStat(token, path)
  if (!entry) throw new Error("找不到這個檔案")
  if (entry.folder) throw new Error("這是資料夾，不是檔案")
  if (!/^\d+$/.test(entry.fileId)) throw new Error("Nextcloud 沒有回傳檔案編號")
  return { fileId: entry.fileId, etag: entry.etag, size: entry.size }
}

/** A WebDAV SEARCH over the member's files under scope (their own files,
 * shares and team folders), matching where. */
async function memberSearch(
  token: NextcloudToken,
  scope: string,
  where: string,
  limit: number
) {
  const { base } = oauth()
  const href = `/files/${encodeURIComponent(token.user)}/${memberPath(scope)}`
  const response = await memberFetch(
    token,
    "SEARCH",
    `${base}/remote.php/dav/`,
    {
      headers: { "content-type": "text/xml" },
      body: `<?xml version="1.0"?><d:searchrequest xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:basicsearch><d:select><d:prop>${PROP_LIST}</d:prop></d:select><d:from><d:scope><d:href>${escapeXml(href)}</d:href><d:depth>infinity</d:depth></d:scope></d:from><d:where>${where}</d:where><d:orderby><d:order><d:prop><d:getlastmodified/></d:prop><d:descending/></d:order></d:orderby><d:limit><d:nresults>${limit}</d:nresults></d:limit></d:basicsearch></d:searchrequest>`,
    }
  )
  if (response.status === 401) throw new TokenRevoked()
  if (response.status === 404) return []
  if (response.status !== 207) fail("SEARCH", response)
  return entriesOf(await response.text(), token.user)
}

/** Where one of the member's files is now, found by its Nextcloud id
 * (renames and moves keep the id), with its ETag and size; null when the
 * member cannot reach it any more. One SEARCH covers the member's own
 * files, shares and team folders. */
export async function memberFileById(
  token: NextcloudToken,
  fileId: string
): Promise<NextcloudEntry | null> {
  if (!/^\d+$/.test(fileId)) return null
  const found = await memberSearch(
    token,
    "/",
    `<d:eq><d:prop><oc:fileid/></d:prop><d:literal>${fileId}</d:literal></d:eq>`,
    5
  )
  return found.find((entry) => entry.fileId === fileId) ?? null
}

/** Files and folders whose name holds query, newest first, under path. */
export async function searchMemberFiles(
  token: NextcloudToken,
  query: string,
  path: string,
  limit: number
) {
  // % is LIKE's wildcard; Nextcloud has no escape for it, so it is left
  // out and every hit is checked again below. _ only widens the match.
  const literal = escapeXml(query.replace(/%/g, ""))
  const found = await memberSearch(
    token,
    path,
    `<d:like><d:prop><d:displayname/></d:prop><d:literal>%${literal}%</d:literal></d:like>`,
    limit
  )
  const needle = query.toLowerCase()
  return found.filter(
    (entry) => entry.path !== "/" && entry.name.toLowerCase().includes(needle)
  )
}

/** One folder of the member's files: folders first, then files, by name. */
export async function listMemberFolder(
  token: NextcloudToken,
  path: string
): Promise<NextcloudEntry[]> {
  const url = memberUrl(token.user, path)
  const response = await memberFetch(
    token,
    "PROPFIND",
    url.endsWith("/") ? url : `${url}/`,
    {
      headers: { depth: "1", "content-type": "application/xml" },
      body: PROPS,
    }
  )
  if (response.status === 404) throw new Error("找不到這個資料夾")
  if (!response.ok) fail("PROPFIND", response)
  const self = path.replace(/\/$/, "") || "/"
  return entriesOf(await response.text(), token.user)
    .filter((entry) => entry.path !== self)
    .sort(
      (a, b) =>
        Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name)
    )
}

/** The raw answer of a GET of one of the member's files, for the caller
 * to read or stream. With etag, only that content (412 otherwise); with
 * range, only those bytes ("start-end", inclusive). */
export async function getMemberFile(
  token: NextcloudToken,
  path: string,
  options: { etag?: string; range?: [number, number]; timeoutMs?: number } = {}
) {
  const headers: Record<string, string> = {}
  // Raw bytes: a compressed answer would not match the size and range.
  headers["accept-encoding"] = "identity"
  if (options.etag) headers["if-match"] = `"${options.etag}"`
  if (options.range)
    headers.range = `bytes=${options.range[0]}-${options.range[1]}`
  const response = await memberFetch(
    token,
    "GET",
    memberUrl(token.user, path),
    {
      headers,
      signal: AbortSignal.timeout(options.timeoutMs ?? 120_000),
    }
  )
  if (response.status === 401) throw new TokenRevoked()
  if (response.status === 412) throw new Error("檔案剛被改過，請再讀一次")
  if (response.status === 404) throw new Error("找不到這個檔案")
  // 416: a range past the end, which only an empty file answers.
  if (response.status === 416) return null
  if (!response.ok || !response.body) fail("GET", response)
  return response
}

/** Reads a whole answer body, refusing it past maxBytes. */
export async function readCapped(response: Response, maxBytes: number) {
  if (Number(response.headers.get("content-length")) > maxBytes)
    throw new Error("檔案太大")
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = response.body!.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel()
      throw new Error("檔案太大")
    }
    chunks.push(value)
  }
  return new Uint8Array(Buffer.concat(chunks))
}

/** Downloads one of the member's files, up to maxBytes, with its ETag.
 * With etag, only that content: a file changed or put in its place since
 * memberFileInfo is refused, so it never lands in the wrong document. */
export async function downloadMemberFile(
  token: NextcloudToken,
  path: string,
  maxBytes: number,
  etag?: string
) {
  const response = await getMemberFile(token, path, { etag })
  if (!response) throw new Error("找不到這個檔案")
  return {
    body: await readCapped(response, maxBytes),
    etag: (response.headers.get("etag") ?? "").replace(/"/g, ""),
  }
}
