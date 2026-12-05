import { expect, test } from "bun:test"
import { createHmac } from "node:crypto"

import { betterAuth } from "better-auth"
import { memoryAdapter } from "better-auth/adapters/memory"
import { genericOAuth } from "better-auth/plugins"

import { memberSignIn } from "@/lib/auth/member-sign-in"

// Issue 15: a guest's dont_remember cookie must not follow the browser into
// a member's Keycloak sign-in. Better Auth's OAuth callback reads it and
// makes the member session end with the browser and never refresh.
// This runs the real sign-in and callback endpoints with a stand-in
// Keycloak (no network), the same plugins as lib/auth, in memory.

const secret = "test-secret-that-is-long-enough-for-better-auth-0123"
const base = "http://localhost:3000"

function makeAuth() {
  return betterAuth({
    baseURL: base,
    secret,
    database: memoryAdapter({
      user: [],
      session: [],
      account: [],
      verification: [],
    }),
    emailAndPassword: { enabled: false },
    session: { cookieCache: { enabled: true, maxAge: 5 * 60 } },
    plugins: [
      genericOAuth({
        config: [
          {
            providerId: "keycloak",
            clientId: "viewer",
            clientSecret: "x",
            authorizationUrl: "https://auth.invalid/auth",
            tokenUrl: "https://auth.invalid/token",
            scopes: ["openid"],
            getToken: async () => ({ accessToken: "a", tokenType: "Bearer" }),
            getUserInfo: async () => ({
              id: "kc-member-1",
              email: "member@winlab.invalid",
              name: "Member",
              emailVerified: true,
            }),
          },
        ],
      }),
      memberSignIn(),
    ],
  })
}

const sign = (value: string) =>
  `${value}.${createHmac("sha256", secret).update(value).digest("base64")}`

/** name=value pairs from Set-Cookie headers, for the next request. */
const jar = (headers: Headers) =>
  headers.getSetCookie().map((c) => c.split(";")[0])

/** The last Set-Cookie for a name: the one the browser keeps. */
function lastCookie(headers: Headers, name: string) {
  return headers
    .getSetCookie()
    .filter((c) => c.startsWith(`${name}=`))
    .at(-1)
}

test("a member who signs in after a guest session gets a remembered session", async () => {
  const auth = makeAuth()
  const ctx = await auth.$context
  const dontRemember = ctx.authCookies.dontRememberToken.name
  const sessionToken = ctx.authCookies.sessionToken.name

  const start = await auth.handler(
    new Request(`${base}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ provider: "keycloak", callbackURL: "/" }),
    })
  )
  expect(start.status).toBe(200)
  const { url } = (await start.json()) as { url: string }
  const authorize = new URL(url)
  const callback = new URL(authorize.searchParams.get("redirect_uri")!)
  callback.searchParams.set("code", "code-1")
  callback.searchParams.set("state", authorize.searchParams.get("state")!)

  // The browser still holds the guest's signed dont_remember cookie.
  const cookie = [
    ...jar(start.headers),
    `${dontRemember}=${encodeURIComponent(sign("true"))}`,
  ].join("; ")
  const done = await auth.handler(
    new Request(callback, { headers: { cookie } })
  )
  expect(done.status).toBe(302)

  const token = lastCookie(done.headers, sessionToken)
  expect(token).toBeDefined()
  // Persistent: Better Auth's 7 days, not a browser-session cookie.
  expect(token).toMatch(/Max-Age=604800/i)

  // The guest's cookie is gone, so later reads refresh the session.
  const kept = lastCookie(done.headers, dontRemember)
  expect(kept).toBeDefined()
  expect(kept).toMatch(/Max-Age=0/i)
})
