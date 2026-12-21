import { createHash, randomBytes } from "node:crypto"

import { decodeJwt } from "jose"

// The lab's own cloud (portal.winlab.tw/cloud), reached as the member who
// linked it. The viewer is a portal /developers application on Keycloak with
// the scope cloud: the member consents once at Keycloak, and the token runs
// only the portal's cloud actions on /api/actions, with that member's own
// access, quota and file log (portal issue 721). The viewer holds no key to
// the file service. CLOUD_CLIENT_ID comes from the environment, and
// CLOUD_CLIENT_SECRET when the application is confidential; a public one
// relies on S256 PKCE and its exact redirect. Without an id the cloud
// cannot be linked.

const issuer = () => process.env.KEYCLOAK_ISSUER!.replace(/\/$/, "")
const portal = () =>
  (process.env.PORTAL_URL ?? "https://portal.winlab.tw").replace(/\/$/, "")
const site = () => (process.env.BETTER_AUTH_URL ?? "").replace(/\/$/, "")

export const canLinkCloud = () =>
  !!process.env.CLOUD_CLIENT_ID && !!process.env.KEYCLOAK_ISSUER

function client() {
  if (!canLinkCloud()) throw new Error("雲端連結還沒設定")
  return {
    id: process.env.CLOUD_CLIENT_ID!,
    secret: process.env.CLOUD_CLIENT_SECRET || null,
    redirectUri: `${site()}/cloud/callback`,
  }
}

/** A PKCE verifier and where to send the member to consent with it. */
export function authorizeUrl(state: string) {
  const { id, redirectUri } = client()
  const verifier = randomBytes(32).toString("base64url")
  const query = new URLSearchParams({
    response_type: "code",
    client_id: id,
    redirect_uri: redirectUri,
    scope: "openid portal-cloud",
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  })
  return {
    verifier,
    url: `${issuer()}/protocol/openid-connect/auth?${query}`,
  }
}

/** The cookie that carries the state and verifier. On an https site a
 * __Host- cookie, which another *.winlab.tw site cannot set for this host. */
export function stateCookie() {
  const secure = site().startsWith("https://")
  return {
    name: secure ? "__Host-cloud_state" : "cloud_state",
    options: {
      httpOnly: true,
      secure,
      sameSite: "lax" as const,
      path: "/",
    },
  }
}

/** Keycloak refused the code or refresh token, or the portal refused the
 * token: the link is gone (revoked, expired, scope withdrawn), unlike a
 * timeout or a server error. */
export class TokenRevoked extends Error {
  constructor(message = "雲端連結已失效，請重新連結") {
    super(message)
  }
}

export type CloudToken = {
  accessToken: string
  refreshToken: string
  expiresAt: Date
  /** When the refresh token stops working; then the member links again. */
  refreshExpiresAt: Date
  /** The Keycloak account the member consented with. */
  sub: string
}

/** How the viewer names itself at Keycloak's token and revoke endpoints:
 * a confidential client with its secret, a public one by its id. */
function credentials(): {
  headers: Record<string, string>
  fields: Record<string, string>
} {
  const { id, secret } = client()
  return secret
    ? {
        headers: {
          authorization: `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString("base64")}`,
        },
        fields: {},
      }
    : { headers: {}, fields: { client_id: id } }
}

async function token(params: Record<string, string>): Promise<CloudToken> {
  const { redirectUri } = client()
  const { headers, fields } = credentials()
  const response = await fetch(`${issuer()}/protocol/openid-connect/token`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...headers,
    },
    body: new URLSearchParams({
      ...params,
      ...fields,
      redirect_uri: redirectUri,
    }),
    signal: AbortSignal.timeout(15_000),
  })
  if (response.status === 400) {
    // invalid_grant: a code or refresh token Keycloak no longer takes.
    // Anything else (invalid_client) is the viewer's own setup.
    const answer = (await response.json().catch(() => null)) as {
      error?: string
    } | null
    if (answer?.error === "invalid_grant")
      throw new TokenRevoked(`Keycloak token failed: ${answer.error}`)
  }
  if (!response.ok) throw new Error(`Keycloak token failed: ${response.status}`)
  const body = (await response.json()) as {
    access_token?: string
    refresh_token?: string
    expires_in?: number
    refresh_expires_in?: number
    scope?: string
  }
  if (!body.access_token || !body.refresh_token)
    throw new Error("Keycloak token answer is missing fields")
  // The member may have unticked the scope on the consent page.
  if (
    !String(body.scope ?? "")
      .split(" ")
      .includes("portal-cloud")
  )
    throw new TokenRevoked("沒有授權雲端檔案")
  // From Keycloak's own token endpoint over TLS: its claims are trusted
  // here, and the portal verifies the signature on every call.
  const { sub } = decodeJwt(body.access_token)
  if (typeof sub !== "string") throw new Error("Keycloak token has no sub")
  const now = Date.now()
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    // A little early, so a token is never used in its last seconds.
    expiresAt: new Date(now + ((body.expires_in ?? 300) - 30) * 1000),
    refreshExpiresAt: new Date(
      now + ((body.refresh_expires_in ?? 1800) - 30) * 1000
    ),
    sub,
  }
}

export const exchangeCode = (code: string, verifier: string) =>
  token({
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
  })

export const refreshToken = (refresh: string) =>
  token({ grant_type: "refresh_token", refresh_token: refresh })

/** Ends the member's consent session at Keycloak. Best effort: the row is
 * gone either way, and an unused refresh token expires by itself. */
export async function revokeToken(refresh: string) {
  const { headers, fields } = credentials()
  await fetch(`${issuer()}/protocol/openid-connect/revoke`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...headers,
    },
    body: new URLSearchParams({
      ...fields,
      token: refresh,
      token_type_hint: "refresh_token",
    }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null)
}

/** The only portal actions the viewer calls. The portal enforces its own,
 * longer list for the cloud scope; this one keeps the viewer to reading. */
export const CLOUD_CALLS = [
  "list_files",
  "list_shared_files",
  "get_file_info",
  "get_file_download",
] as const
type Call = (typeof CLOUD_CALLS)[number]

/** One portal cloud action as the member. A refusal (wrong folder, a file
 * they may not read) comes back in the portal's words. */
async function call<T>(
  accessToken: string,
  name: Call,
  input: object
): Promise<T> {
  if (!CLOUD_CALLS.includes(name)) throw new Error(`not a cloud call: ${name}`)
  const response = await fetch(`${portal()}/api/actions/${name}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null)
  if (!response || response.status >= 500)
    throw new Error("雲端暫時連不上，請稍後再試")
  const body = (await response.json().catch(() => null)) as {
    error?: string
  } | null
  if (response.status === 401 || response.status === 403)
    throw new TokenRevoked()
  if (!response.ok) throw new Error(body?.error ?? "雲端拒絕了這個要求")
  return body as T
}

export type CloudEntry = {
  id: string
  name: string
  kind: "folder" | "file"
  size: number
  modified: string
  /** Set for what others shared: their name. */
  owner?: string
}

/** One folder of the member's own files (null: the top), or what others
 * shared with them. */
export async function listCloudFolder(
  accessToken: string,
  folder: string | null | "shared"
): Promise<{ entries: CloudEntry[]; trail: { id: string; name: string }[] }> {
  if (folder === "shared") {
    const { entries } = await call<{ entries: CloudEntry[] }>(
      accessToken,
      "list_shared_files",
      {}
    )
    return { entries, trail: [] }
  }
  return call(accessToken, "list_files", { folder_id: folder })
}

export async function cloudFileInfo(accessToken: string, id: string) {
  return call<{ id: string; name: string; kind: string; size: number }>(
    accessToken,
    "get_file_info",
    { id }
  )
}

/** A file's bytes, read through a download address the portal signs for
 * this member (and logs as their download). At most maxBytes; the sha256
 * the portal gave must match. */
export async function downloadCloudFile(
  accessToken: string,
  id: string,
  maxBytes: number
) {
  const file = await call<{
    name: string
    size: number
    sha256: string
    url: string
  }>(accessToken, "get_file_download", { id })
  if (file.size > maxBytes) throw new Error("檔案太大")
  const response = await fetch(file.url, {
    signal: AbortSignal.timeout(120_000),
  }).catch(() => null)
  if (!response?.ok || !response.body)
    throw new Error("雲端暫時連不上，請稍後再試")
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = response.body.getReader()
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
  const body = Buffer.concat(chunks)
  if (createHash("sha256").update(body).digest("hex") !== file.sha256)
    throw new Error("雲端檔案下載不完整，請再試一次")
  return { name: file.name, body, sha256: file.sha256 }
}
