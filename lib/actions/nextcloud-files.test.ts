import { afterAll, expect, test } from "bun:test"
import { randomBytes } from "node:crypto"

// The agent policy (who sees what), and the single use of a download URL
// against a real, migrated Postgres named by SHARE_TEST_DATABASE_URL
// (skipped without one).
const url = process.env.SHARE_TEST_DATABASE_URL
if (url) process.env.DATABASE_URL = url

const files = await import("@/lib/actions/nextcloud-files")
const { readable, visible, textLike } = files

test("never-read names hide the file and everything under them", () => {
  for (const path of [
    "/.env",
    "/proj/.env.local",
    "/home/.ssh/config",
    "/keys/id_ed25519",
    "/a/server.key",
    "/a/cert.pem",
    "/vault.kdbx",
    "/x/.git-credentials",
  ])
    expect(readable(path, [])).toBe(false)
  for (const path of ["/notes.md", "/proj/env.md", "/keyboard.txt", "/a/b"])
    expect(readable(path, [])).toBe(true)
})

test("allowed folders limit reads, and listings show only the way there", () => {
  const folders = ["/Lab/notes"]
  expect(readable("/Lab/notes", folders)).toBe(true)
  expect(readable("/Lab/notes/a.md", folders)).toBe(true)
  expect(readable("/Lab/notesX/a.md", folders)).toBe(false)
  expect(readable("/Lab/other.md", folders)).toBe(false)
  expect(visible({ path: "/", folder: true }, folders)).toBe(true)
  expect(visible({ path: "/Lab", folder: true }, folders)).toBe(true)
  expect(visible({ path: "/Lab", folder: false }, folders)).toBe(false)
  expect(visible({ path: "/Private", folder: true }, folders)).toBe(false)
  expect(readable("/Lab", folders)).toBe(false)
})

test("text files by name or type", () => {
  expect(textLike({ name: "a.md", type: "" })).toBe(true)
  expect(textLike({ name: "data.csv", type: "" })).toBe(true)
  expect(textLike({ name: "Dockerfile", type: "" })).toBe(true)
  expect(textLike({ name: "x", type: "text/plain" })).toBe(true)
  expect(textLike({ name: "a.pdf", type: "application/pdf" })).toBe(false)
  expect(textLike({ name: "a.png", type: "image/png" })).toBe(false)
})

test.skipIf(!url)("a download URL works once, even when raced", async () => {
  const { db } = await import("@/lib/db")
  const { sql } = await import("drizzle-orm")
  const tag = randomBytes(3).toString("hex")
  const [person] = (
    await db.execute<{ id: string }>(sql`
      insert into users (name, email, email_verified)
      values (${"dl-" + tag}, ${`dl-${tag}@example.test`}, true)
      returning id`)
  ).rows
  afterAll(async () => {
    await db.execute(sql`delete from users where id = ${person.id}`)
  })
  const secret = randomBytes(32).toString("base64url")
  const { createHash } = await import("node:crypto")
  const hash = createHash("sha256").update(secret).digest("hex")
  const insert = async (expires: string) =>
    (
      await db.execute<{ id: string }>(sql`
        insert into nextcloud_downloads (secret_hash, user_id, file_id, etag, expires_at)
        values (${hash + expires}, ${person.id}, '1', 'e', now() + ${expires}::interval)
        returning id`)
    ).rows[0].id
  // The stored hash has the suffix: swap it back for the real one.
  const live = await insert("5 minutes")
  await db.execute(
    sql`update nextcloud_downloads set secret_hash = ${hash} where id = ${live}`
  )
  const results = await Promise.all(
    Array.from({ length: 8 }, () => files.takeDownload(live, secret))
  )
  expect(results.filter(Boolean)).toHaveLength(1)
  expect(await files.takeDownload(live, secret)).toBeNull()

  const wrong = randomBytes(32).toString("base64url")
  const other = await insert("5 minutes")
  expect(await files.takeDownload(other, wrong)).toBeNull()

  const old = await insert("-1 minute")
  const oldSecret = randomBytes(32).toString("base64url")
  await db.execute(
    sql`update nextcloud_downloads set secret_hash = ${createHash("sha256").update(oldSecret).digest("hex")} where id = ${old}`
  )
  expect(await files.takeDownload(old, oldSecret)).toBeNull()
})

test("a streamed download gets time for a slow client", () => {
  const { streamTimeoutMs, MAX_DOWNLOAD_BYTES } = files
  expect(streamTimeoutMs(1024)).toBe(120_000)
  // 100 MB at 100 KB/s needs about 1024 s, far past the old 120 s.
  expect(streamTimeoutMs(MAX_DOWNLOAD_BYTES)).toBe(1_024_000)
})
