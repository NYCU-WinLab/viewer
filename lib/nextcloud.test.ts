import { expect, test } from "bun:test"
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"

import { MEMBER_METHODS, memberFetch, type MemberMethod } from "@/lib/nextcloud"

// A member's Nextcloud token can do anything the member can, writes
// included: the viewer only ever reads with it. These fail when a write
// method or a second way to send the token appears.

const token = {
  accessToken: "test",
  refreshToken: "test",
  expiresAt: new Date(),
  user: "alice",
}

test("member token methods are GET, PROPFIND and SEARCH only", () => {
  expect([...MEMBER_METHODS].sort()).toEqual(["GET", "PROPFIND", "SEARCH"])
})

test("memberFetch refuses every other method before sending", () => {
  process.env.NEXTCLOUD_URL = "https://nextcloud.example"
  process.env.NEXTCLOUD_OAUTH_CLIENT_ID = "x"
  process.env.NEXTCLOUD_OAUTH_CLIENT_SECRET = "x"
  process.env.BETTER_AUTH_URL = "https://viewer.example"
  const url = "https://nextcloud.example/remote.php/dav/files/alice/a.txt"
  for (const method of [
    "PUT",
    "POST",
    "DELETE",
    "MKCOL",
    "MOVE",
    "COPY",
    "PROPPATCH",
    "LOCK",
    "UNLOCK",
    "PATCH",
    "get",
  ])
    expect(() => memberFetch(token, method as MemberMethod, url)).toThrow(
      "not allowed"
    )
  // OCS (shares, users) is not WebDAV: refused too.
  expect(() =>
    memberFetch(
      token,
      "GET",
      "https://nextcloud.example/ocs/v2.php/apps/files_sharing/api/v1/shares"
    )
  ).toThrow("not allowed")
})

async function* sources(dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) yield* sources(path)
    else if (/\.[cm]?[jt]sx?$/.test(entry.name)) yield path
  }
}

test("the member token is sent only by memberFetch", async () => {
  const sent: string[] = []
  for (const dir of ["lib", "app", "components", "scripts"])
    for await (const path of sources(dir)) {
      if (path.endsWith(".test.ts")) continue
      const text = await readFile(path, "utf8")
      // Any use of a token's accessToken next to an authorization header.
      const uses = text.match(/Bearer \$\{[^}]*accessToken[^}]*\}/g) ?? []
      sent.push(...uses.map(() => path))
    }
  expect(sent).toEqual(["lib/nextcloud.ts"])
  const source = await readFile("lib/nextcloud.ts", "utf8")
  const body = source.slice(
    source.indexOf("export function memberFetch("),
    source.indexOf("export type NextcloudEntry")
  )
  expect(body).toContain("Bearer ${token.accessToken}")
  // Every other request in lib/nextcloud.ts is the service account (its
  // own folder) or the OAuth token endpoint, which sends no member token.
  expect(source.match(/\bfetch\(/g)?.length).toBe(3)
})
