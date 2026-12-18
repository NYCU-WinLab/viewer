import { afterAll, beforeAll, expect, mock, test } from "bun:test"
import { randomBytes } from "node:crypto"

// Deleting a document removes its row, then its Nextcloud folder. When
// Nextcloud fails that DELETE, the folder must still go once Nextcloud is
// back, or a document the member deleted stays in storage for good
// (issue 3). Runs against a real, migrated Postgres named by
// DELETE_TEST_DATABASE_URL and is skipped without one. Nextcloud is a fake
// that keeps a set of folders and can be switched off.
const url = process.env.DELETE_TEST_DATABASE_URL
if (url) process.env.DATABASE_URL = url

const folders = new Set<string>()
let nextcloudUp = true
const nextcloud = await import("@/lib/nextcloud")
mock.module("@/lib/nextcloud", () => ({
  ...nextcloud,
  deleteDocumentFiles: async (documentId: string) => {
    if (!nextcloudUp) throw new Error("Nextcloud DELETE failed: 503")
    folders.delete(documentId)
  },
}))

const { db } = await import("@/lib/db")
const { sql } = await import("drizzle-orm")
const { deleteDocument } = await import("@/lib/actions/documents")

let userId = ""
const actor = () => ({ userId, via: "web" as const })

async function newDocument() {
  const [row] = (
    await db.execute(sql`
      insert into documents (name, owner_id, latest_version)
      values ('Delete test', ${userId}, 1)
      returning id`)
  ).rows as { id: string }[]
  folders.add(row.id)
  return row.id
}

beforeAll(async () => {
  if (!url) return
  const [member] = (
    await db.execute(sql`
      insert into users (name, email, email_verified)
      values ('Delete Test', ${`del${randomBytes(4).toString("hex")}@example.test`}, true)
      returning id`)
  ).rows as { id: string }[]
  userId = member.id
})

afterAll(async () => {
  if (!url) return
  await db.execute(sql`delete from users where id = ${userId}`)
})

test.skipIf(!url)(
  "a folder Nextcloud failed to delete goes once Nextcloud is back",
  async () => {
    const first = await newDocument()
    nextcloudUp = false
    // The row is gone either way; the member is not shown a failure for a
    // document that no longer exists.
    await deleteDocument.run(actor(), { id: first })
    const left = await db.execute(
      sql`select 1 from documents where id = ${first}`
    )
    expect(left.rows.length).toBe(0)
    expect(folders.has(first)).toBe(true)

    nextcloudUp = true
    // Any later deletion retries the ones that failed.
    const second = await newDocument()
    await deleteDocument.run(actor(), { id: second })
    expect(folders.has(second)).toBe(false)
    expect(folders.has(first)).toBe(false)
  }
)

test.skipIf(!url)(
  "the retry never deletes the folder of a document that exists",
  async () => {
    const live = await newDocument()
    // A queued id whose row is (somehow) present again is left alone.
    await db.execute(
      sql`insert into document_file_deletions (document_id) values (${live})`
    )
    const { retryFileDeletions } =
      await import("@/lib/actions/document-deletions")
    await retryFileDeletions()
    expect(folders.has(live)).toBe(true)
    const queued = await db.execute(
      sql`select 1 from document_file_deletions where document_id = ${live}`
    )
    expect(queued.rows.length).toBe(0)
    await db.execute(sql`delete from documents where id = ${live}`)
  }
)
