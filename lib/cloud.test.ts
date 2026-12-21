import { afterAll, beforeAll, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"

// lib/cloud.ts against a stand-in Keycloak and portal: the viewer reaches
// the lab cloud only through the portal actions it lists, as the member,
// and treats a refused or partial answer as such.

const seen: string[] = []
/** What the stand-in Keycloak answers to the next token request. */
let keycloak: { status: number; body: object } = { status: 200, body: {} }
let fileBody = Buffer.from("%PDF-1.4 hello")
let fileSha = createHash("sha256").update(fileBody).digest("hex")
let portalStatus = 200
let lastCredentials: { basic: string | null; clientId: string | null } = {
  basic: null,
  clientId: null,
}

const jwt = (claims: object) =>
  `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`

const server = Bun.serve({
  port: 0,
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname.endsWith("/protocol/openid-connect/token")) {
      const form = await request.formData()
      seen.push(`token ${form.get("grant_type")}`)
      lastCredentials = {
        basic: request.headers.get("authorization"),
        clientId: form.get("client_id") as string | null,
      }
      return Response.json(keycloak.body, { status: keycloak.status })
    }
    if (url.pathname.startsWith("/api/actions/")) {
      const name = url.pathname.split("/").pop()!
      seen.push(`${name} ${request.headers.get("authorization")}`)
      if (portalStatus !== 200)
        return Response.json({ error: "refused" }, { status: portalStatus })
      if (name === "get_file_download")
        return Response.json({
          name: "a.pdf",
          size: fileBody.length,
          sha256: fileSha,
          url: `${url.origin}/objects/x?ticket=t`,
        })
      return Response.json({ entries: [], trail: [] })
    }
    if (url.pathname.startsWith("/objects/")) return new Response(fileBody)
    return new Response(null, { status: 404 })
  },
})

beforeAll(() => {
  process.env.KEYCLOAK_ISSUER = `http://127.0.0.1:${server.port}/realms/winlab`
  process.env.PORTAL_URL = `http://127.0.0.1:${server.port}`
  process.env.BETTER_AUTH_URL = "https://viewer.example"
  process.env.CLOUD_CLIENT_ID = "viewer-cloud"
  process.env.CLOUD_CLIENT_SECRET = "secret"
})
afterAll(() => server.stop(true))

const cloud = await import("@/lib/cloud")

test("the consent link asks for portal-cloud with S256 PKCE", () => {
  const { url, verifier } = cloud.authorizeUrl("state1")
  const query = new URL(url).searchParams
  expect(query.get("scope")).toBe("openid portal-cloud")
  expect(query.get("code_challenge_method")).toBe("S256")
  expect(query.get("code_challenge")).toBe(
    createHash("sha256").update(verifier).digest("base64url")
  )
  expect(query.get("redirect_uri")).toBe(
    "https://viewer.example/cloud/callback"
  )
})

test("a token without portal-cloud, or a refused code, is not a link", async () => {
  keycloak = {
    status: 200,
    body: {
      access_token: jwt({ sub: "s1" }),
      refresh_token: "r",
      scope: "openid portal-profile",
    },
  }
  await expect(cloud.exchangeCode("c", "v")).rejects.toBeInstanceOf(
    cloud.TokenRevoked
  )
  keycloak = { status: 400, body: { error: "invalid_grant" } }
  await expect(cloud.refreshToken("r")).rejects.toBeInstanceOf(
    cloud.TokenRevoked
  )
  // The viewer's own setup is wrong: not the member's link that failed.
  keycloak = { status: 401, body: { error: "invalid_client" } }
  const error = await cloud.refreshToken("r").catch((e) => e)
  expect(error).not.toBeInstanceOf(cloud.TokenRevoked)
  keycloak = {
    status: 200,
    body: {
      access_token: jwt({ sub: "s1" }),
      refresh_token: "r2",
      scope: "openid portal-cloud",
      expires_in: 300,
      refresh_expires_in: 1800,
    },
  }
  const token = await cloud.exchangeCode("c", "v")
  expect(token.sub).toBe("s1")
  expect(token.refreshToken).toBe("r2")
})

test("a download must be whole, within the limit, with the portal's hash", async () => {
  portalStatus = 200
  const file = await cloud.downloadCloudFile("tok", "id1", 1024)
  expect(file.body.toString()).toBe("%PDF-1.4 hello")
  await expect(cloud.downloadCloudFile("tok", "id1", 4)).rejects.toThrow("太大")
  fileSha = "0".repeat(64)
  await expect(cloud.downloadCloudFile("tok", "id1", 1024)).rejects.toThrow(
    "不完整"
  )
  fileSha = createHash("sha256").update(fileBody).digest("hex")
  fileBody = Buffer.from("%PDF-1.4 hello")
})

test("a token the portal refuses ends the link", async () => {
  for (const status of [401, 403]) {
    portalStatus = status
    await expect(cloud.listCloudFolder("tok", null)).rejects.toBeInstanceOf(
      cloud.TokenRevoked
    )
  }
  portalStatus = 400
  const error = await cloud.listCloudFolder("tok", null).catch((e) => e)
  expect(error).not.toBeInstanceOf(cloud.TokenRevoked)
  portalStatus = 200
})

test("only the listed portal actions are ever called, with the member's token", async () => {
  await cloud.listCloudFolder("tok", null)
  await cloud.listCloudFolder("tok", "shared")
  await cloud.cloudFileInfo("tok", "id1")
  const called = seen
    .filter((line) => !line.startsWith("token "))
    .map((line) => line.split(" "))
  for (const [name, , bearer] of called) {
    expect(cloud.CLOUD_CALLS as readonly string[]).toContain(name)
    expect(bearer).toBe("tok")
  }
  expect([...cloud.CLOUD_CALLS].sort()).toEqual([
    "get_file_download",
    "get_file_info",
    "list_files",
    "list_shared_files",
  ])
})

test("only lib/cloud.ts calls the portal's actions with a cloud token", async () => {
  const files: string[] = []
  for (const dir of ["app", "lib", "components"])
    for (const name of await readdir(dir, { recursive: true }))
      if (/\.tsx?$/.test(name) && !name.endsWith(".test.ts"))
        files.push(join(dir, name))
  const callers = []
  for (const file of files)
    if ((await readFile(file, "utf8")).includes("/api/actions/"))
      callers.push(file)
  // lib/portal.ts sends invitations with the viewer's own service key.
  expect(callers.sort()).toEqual(["lib/cloud.ts", "lib/portal.ts"])
})

test("a public application names itself; a confidential one sends its secret", async () => {
  keycloak = {
    status: 200,
    body: {
      access_token: jwt({ sub: "s1" }),
      refresh_token: "r",
      scope: "openid portal-cloud",
    },
  }
  await cloud.refreshToken("r")
  expect(lastCredentials.basic).toStartWith("Basic ")
  expect(lastCredentials.clientId).toBeNull()
  delete process.env.CLOUD_CLIENT_SECRET
  try {
    expect(cloud.canLinkCloud()).toBe(true)
    await cloud.refreshToken("r")
    expect(lastCredentials.basic).toBeNull()
    expect(lastCredentials.clientId).toBe("viewer-cloud")
  } finally {
    process.env.CLOUD_CLIENT_SECRET = "secret"
  }
})
