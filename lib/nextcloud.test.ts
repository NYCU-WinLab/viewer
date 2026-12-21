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
  // Only these files may touch a token's accessToken at all: the module
  // that sends it, the one that seals and refreshes it, and the action
  // that stores it at link time.
  const allowed = [
    "lib/nextcloud.ts",
    "lib/actions/nextcloud-token.ts",
    "lib/actions/nextcloud.ts",
    // The lab cloud's own token, guarded by lib/cloud.test.ts.
    "lib/cloud.ts",
    "lib/actions/cloud-token.ts",
    "lib/actions/cloud.ts",
  ]
  const touched: string[] = []
  for (const dir of ["lib", "app", "components", "scripts"])
    for await (const path of sources(dir)) {
      if (path.endsWith(".test.ts") || path.startsWith("lib/db/")) continue
      if (/accessToken/.test(await readFile(path, "utf8"))) touched.push(path)
    }
  expect(touched.filter((path) => !allowed.includes(path))).toEqual([])
  // lib/actions/nextcloud.ts only seals it.
  const link = await readFile("lib/actions/nextcloud.ts", "utf8")
  expect(link.match(/accessToken/g)).toEqual(["accessToken", "accessToken"])
  expect(link).toContain("accessToken: seal(token.accessToken)")
  // In lib/nextcloud.ts, only the token answer and memberFetch use it.
  const source = await readFile("lib/nextcloud.ts", "utf8")
  const body = source.slice(
    source.indexOf("export function memberFetch("),
    source.indexOf("export type NextcloudEntry")
  )
  expect(body.match(/accessToken/g)).toEqual(["accessToken"])
  expect(body).toContain("Bearer ${token.accessToken}")
  expect(source.match(/\.accessToken/g)?.length).toBe(1)
  // Every other request in lib/nextcloud.ts is the service account (its
  // own folder) or the OAuth token endpoint, which sends no member token.
  expect(source.match(/\bfetch\(/g)?.length).toBe(3)
})
