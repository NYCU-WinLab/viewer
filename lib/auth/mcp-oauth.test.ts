import { afterEach, describe, expect, test } from "bun:test"

import type { Flight } from "@/lib/auth/mcp-oauth"

process.env.BETTER_AUTH_URL ??= "https://viewer.example"
process.env.BETTER_AUTH_SECRET ??= "test-secret-test-secret-test-secret"
process.env.KEYCLOAK_ISSUER ??= "https://auth.example/realms/winlab"

const oauth = await import("@/lib/auth/mcp-oauth")

const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
const claudeCallback = "https://claude.ai/api/mcp/auth_callback"
const gemini =
  "https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-52daa21ec0e98956d5f21956"

function authorizeQuery(clientId: string, redirect: string, extra = {}) {
  return new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirect,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "s1",
    ...extra,
  })
}

// A client ID metadata document server: url -> answer.
function serveDocuments(docs: Record<string, () => Response>) {
  const asked: string[] = []
  oauth.setMetadataFetch(async (input) => {
    const url = String(input instanceof Request ? input.url : input)
    asked.push(url)
    const answer = docs[url]
    if (!answer) throw new TypeError("no such host")
    return answer()
  })
  return asked
}
const doc = (id: string, extra: Record<string, unknown> = {}) =>
  Response.json({
    client_id: id,
    client_name: "Claude",
    redirect_uris: [claudeCallback],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    ...extra,
  })

afterEach(() => serveDocuments({}))

describe("redirect URIs", () => {
  test("hosted callbacks, loopback http and the Gemini relay", () => {
    for (const ok of [
      claudeCallback,
      "https://claude.com/api/mcp/auth_callback",
      "https://chatgpt.com/connector_platform_oauth_redirect",
      gemini,
      "http://localhost:3119/callback",
      "http://127.0.0.1:8080/cb?x=1",
      "http://[::1]:9/cb",
    ])
      expect([ok, oauth.allowedRedirect(ok)]).toEqual([ok, true])
  })
  test("every other https address, native schemes and lookalikes", () => {
    for (const bad of [
      "https://evil.example/cb",
      "https://claude.ai/api/mcp/auth_callback/x",
      "https://chatgpt.com/connector_platform_oauth_redirect?x=1",
      "http://localhost/cb",
      "http://localhost:3119/cb#x",
      "http://localhost.evil.example:3119/cb",
      "https://localhost:3119/cb",
      "myapp://cb",
      "javascript:alert(1)",
      42,
    ])
      expect([bad, oauth.allowedRedirect(bad)]).toEqual([bad, false])
  })
})

describe("dynamic registration", () => {
  test("a public client registers and is found again", async () => {
    const r = oauth.register({
      client_name: "Gemini",
      redirect_uris: [gemini],
    })
    if (!r.ok) throw new Error(r.error)
    const id = r.client.client_id as string
    expect(id.startsWith("vmc_")).toBe(true)
    expect(r.client.client_secret).toBeUndefined()
    const client = await oauth.findClient(id)
    expect(client?.name).toBe("Gemini")
    expect(client?.trusted).toEqual([])
  })
  test("a confidential client authenticates only with its secret", async () => {
    const r = oauth.register({
      redirect_uris: ["http://127.0.0.1:3119/cb"],
      token_endpoint_auth_method: "client_secret_post",
    })
    if (!r.ok) throw new Error(r.error)
    const id = r.client.client_id as string
    const asks = (secret: string) =>
      oauth.authenticate(
        new Request("https://viewer.example/oauth/token"),
        new URLSearchParams({ client_id: id, client_secret: secret })
      )
    expect((await asks(r.client.client_secret as string))?.id).toBe(id)
    expect(await asks("wrong")).toBeNull()
  })
  test("bad metadata and tampered ids are refused", async () => {
    expect(
      oauth.register({ redirect_uris: ["https://evil.example/cb"] }).ok
    ).toBe(false)
    expect(
      oauth.register({
        redirect_uris: [gemini],
        token_endpoint_auth_method: "private_key_jwt",
      }).ok
    ).toBe(false)
    const r = oauth.register({ redirect_uris: [gemini] })
    if (!r.ok) throw new Error(r.error)
    const id = r.client.client_id as string
    const flipped =
      id.slice(0, -2) + (id.at(-2) === "A" ? "B" : "A") + id.at(-1)
    expect(await oauth.findClient(flipped)).toBeNull()
    // The portal's ids are sealed with other keys.
    expect(await oauth.findClient("pmc_" + id.slice(4))).toBeNull()
  })
})

describe("the preset client viewer-mcp", () => {
  test("its fixed redirects go straight to Keycloak", async () => {
    const preset = (await oauth.findClient("viewer-mcp"))!
    expect(preset.trusted).toEqual([
      "http://localhost:3119/callback",
      "http://localhost:3118/callback",
      claudeCallback,
    ])
    const read = await oauth.readAuthorize(
      authorizeQuery("viewer-mcp", "http://localhost:3119/callback", {
        code_challenge_method: "plain",
      })
    )
    // A bad request on a fixed redirect goes back to the client.
    expect("redirect" in read && read.redirect).toBe(
      "http://localhost:3119/callback"
    )
    expect(oauth.clientRedirect(preset, "http://localhost:9999/cb")).toBe(false)
  })
})

describe("client ID metadata documents", () => {
  const id = "https://claude.ai/oauth/claude-code-client-metadata"

  test("the metadata says CIMD is supported, with public clients", () => {
    const meta = oauth.serverMetadata()
    expect(meta.client_id_metadata_document_supported).toBe(true)
    expect(meta.token_endpoint_auth_methods_supported).toContain("none")
    expect(meta.issuer).toBe("https://viewer.example")
  })

  test("which ids count as a metadata URL", () => {
    for (const ok of [id, "https://app.example/client.json"])
      expect([ok, oauth.isMetadataUrl(ok)]).toEqual([ok, true])
    for (const bad of [
      "https://app.example/",
      "https://app.example",
      "http://app.example/client",
      "https://user@app.example/client",
      "https://app.example/client#x",
      "https://app.example/a/../client",
      "https://203.0.113.9/client",
      "https://[::1]/client",
      "https://localhost/client",
      "https://APP.example/client",
      "viewer-mcp",
    ])
      expect([bad, oauth.isMetadataUrl(bad)]).toEqual([bad, false])
  })

  test("a good document is a public client, asked about on consent", async () => {
    const asked = serveDocuments({ [id]: () => doc(id) })
    const client = await oauth.findClient(id)
    expect(client).toEqual({
      id,
      name: "Claude",
      redirects: [claudeCallback],
      method: "none",
      trusted: [],
    })
    // Cached: one fetch for both lookups.
    await oauth.findClient(id)
    expect(asked).toEqual([id])
  })

  test("Claude Code's document: loopback redirects match any port", async () => {
    // As served at this id on 2026-12-21.
    const code = "https://claude.ai/oauth/claude-code-client-metadata"
    serveDocuments({
      [code]: () =>
        Response.json({
          client_id: code,
          client_name: "Claude Code",
          client_uri: "https://claude.ai",
          redirect_uris: [
            "http://localhost/callback",
            "http://127.0.0.1/callback",
          ],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          application_type: "native",
          token_endpoint_auth_method: "none",
        }),
    })
    const client = (await oauth.findClient(code))!
    expect(client.name).toBe("Claude Code")
    for (const ok of [
      "http://localhost:51234/callback",
      "http://127.0.0.1:3119/callback",
      "http://localhost/callback",
    ])
      expect([ok, oauth.clientRedirect(client, ok)]).toEqual([ok, true])
    for (const bad of [
      "http://localhost:51234/other",
      "http://[::1]:51234/callback",
      "http://localhost.evil.example:51234/callback",
      "https://localhost:51234/callback",
      "http://localhost:51234/callback#x",
    ])
      expect([bad, oauth.clientRedirect(client, bad)]).toEqual([bad, false])
    const read = await oauth.readAuthorize(
      authorizeQuery(code, "http://localhost:51234/callback")
    )
    expect("flight" in read && read.flight.n).toBe("Claude Code")
  })

  test("a document that does not hold up is no client", async () => {
    const cases: [string, () => Response][] = [
      ["other id", () => doc("https://claude.ai/other")],
      ["secret", () => doc(id, { client_secret: "x" })],
      [
        "confidential",
        () => doc(id, { token_endpoint_auth_method: "private_key_jwt" }),
      ],
      [
        "foreign redirect",
        () => doc(id, { redirect_uris: ["https://evil.example/cb"] }),
      ],
      ["no redirect", () => doc(id, { redirect_uris: [] })],
      ["implicit", () => doc(id, { response_types: ["token"] })],
      ["404", () => new Response("no", { status: 404 })],
      [
        "redirect",
        () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://evil.example/x" },
          }),
      ],
      ["not json", () => new Response("<html>")],
      ["array", () => Response.json([])],
      [
        "too big",
        () =>
          new Response(
            JSON.stringify({ client_id: id, pad: "x".repeat(20000) })
          ),
      ],
    ]
    for (const [why, answer] of cases) {
      serveDocuments({ [id]: answer })
      expect([why, await oauth.findClient(id)]).toEqual([why, null])
    }
    serveDocuments({})
    expect(await oauth.findClient(id)).toBeNull()
  })

  test("sign-in with PKCE, end to end, with Keycloak simulated", async () => {
    serveDocuments({ [id]: () => doc(id) })
    const { GET: authorize } = await import("@/app/oauth/authorize/route")
    const { POST: approve } = await import("@/app/oauth/approve/route")
    const { GET: callback } = await import("@/app/oauth/callback/route")
    const { POST: token } = await import("@/app/oauth/token/route")
    const site = oauth.origin

    // 1. A CIMD client always gets the consent page first.
    const start = await authorize(
      new Request(
        `${site}/oauth/authorize?${authorizeQuery(id, claudeCallback, {
          resource: oauth.mcpResource,
        })}`
      )
    )
    expect(start.status).toBe(302)
    const consent = new URL(start.headers.get("location")!, site)
    expect(consent.pathname).toBe("/oauth/consent")
    const cookie = start.headers.get("set-cookie")!.split(";")[0]
    const flight = oauth.unseal<Flight>(
      "consent",
      consent.searchParams.get("t")
    )
    expect(flight?.n).toBe("Claude")
    expect(oauth.destination(flight!.r)).toBe("claude.ai")

    // 2. Allowed: on to Keycloak as viewer-mcp, with the client's challenge.
    const approveWith = (headers: Record<string, string>) =>
      approve(
        new Request(`${site}/oauth/approve`, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            ...headers,
          },
          body: new URLSearchParams({
            t: consent.searchParams.get("t")!,
            allow: "yes",
          }).toString(),
        })
      )
    // Another site's form, or another browser, does not count.
    expect(
      (await approveWith({ origin: "https://evil.example", cookie })).status
    ).toBe(400)
    expect((await approveWith({ origin: site })).status).toBe(400)
    const allowed = await approveWith({ origin: site, cookie })
    expect(allowed.status).toBe(303)
    const kc = new URL(allowed.headers.get("location")!)
    expect(kc.origin + kc.pathname).toBe(
      `${process.env.KEYCLOAK_ISSUER}/protocol/openid-connect/auth`
    )
    expect(kc.searchParams.get("client_id")).toBe("viewer-mcp")
    expect(kc.searchParams.get("redirect_uri")).toBe(oauth.callbackUrl)
    expect(kc.searchParams.get("code_challenge")).toBe(challenge)

    // 3. Keycloak comes back: the browser goes to claude.ai with a sealed code.
    const back = callback(
      new Request(
        `${oauth.callbackUrl}?${new URLSearchParams({
          state: kc.searchParams.get("state")!,
          code: "kc-code-1",
          iss: process.env.KEYCLOAK_ISSUER!,
        })}`,
        { headers: { cookie } }
      )
    )
    expect(back.status).toBe(302)
    const toClient = new URL(back.headers.get("location")!)
    expect(toClient.origin + toClient.pathname).toBe(claudeCallback)
    expect(toClient.searchParams.get("iss")).toBe(oauth.issuer)
    const code = toClient.searchParams.get("code")!
    expect(code).not.toBe("kc-code-1")

    // 4. The client redeems the code; Keycloak checks the verifier.
    const sent: URLSearchParams[] = []
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      sent.push(new URLSearchParams(String(init?.body)))
      return Response.json({ access_token: "at", refresh_token: "rt" })
    }) as typeof fetch
    const redeem = (form: Record<string, string>) =>
      token(
        new Request(`${site}/oauth/token`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams(form).toString(),
        })
      )
    const good = {
      grant_type: "authorization_code",
      client_id: id,
      code,
      redirect_uri: claudeCallback,
      code_verifier: verifier,
      resource: oauth.mcpResource,
    }
    try {
      for (const bad of [
        { client_id: "viewer-mcp" },
        { redirect_uri: "https://claude.com/api/mcp/auth_callback" },
        { resource: "https://portal.winlab.tw/mcp" },
        { code_verifier: "" },
      ])
        expect(
          (await redeem({ ...good, ...bad })).status
        ).toBeGreaterThanOrEqual(400)
      expect(sent).toHaveLength(0)

      const res = await redeem(good)
      expect(res.status).toBe(200)
      expect(sent[0].get("client_id")).toBe("viewer-mcp")
      expect(sent[0].get("code")).toBe("kc-code-1")
      expect(sent[0].get("code_verifier")).toBe(verifier)
      expect(sent[0].get("redirect_uri")).toBe(oauth.callbackUrl)

      // Refresh works while the document holds, and fails closed when the
      // document can no longer be read.
      expect(
        (
          await redeem({
            grant_type: "refresh_token",
            client_id: id,
            refresh_token: "rt",
          })
        ).status
      ).toBe(200)
      serveDocuments({})
      expect(
        (
          await redeem({
            grant_type: "refresh_token",
            client_id: id,
            refresh_token: "rt",
          })
        ).status
      ).toBe(401)
      expect(sent).toHaveLength(2)
    } finally {
      globalThis.fetch = realFetch
    }
  })
})

describe("discovery", () => {
  test("every issuer path names this server, /api/auth included", async () => {
    const asRoute =
      await import("@/app/.well-known/oauth-authorization-server/[[...issuer]]/route")
    const oidcRoute =
      await import("@/app/.well-known/openid-configuration/[[...issuer]]/route")
    const prmRoute =
      await import("@/app/.well-known/oauth-protected-resource/[[...resource]]/route")
    for (const get of [asRoute.GET, oidcRoute.GET]) {
      const body = await get().json()
      expect(body.issuer).toBe("https://viewer.example")
      expect(body.authorization_endpoint).toBe(
        "https://viewer.example/oauth/authorize"
      )
      expect(body.client_id_metadata_document_supported).toBe(true)
    }
    const prm = await prmRoute.GET().json()
    expect(prm.resource).toBe("https://viewer.example/mcp")
    expect(prm.authorization_servers).toEqual(["https://viewer.example"])
  })
})
