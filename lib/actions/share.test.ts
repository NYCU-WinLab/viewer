import { afterAll, beforeAll, expect, test } from "bun:test"
import { randomBytes } from "node:crypto"

import { Client } from "pg"

// Runs against a real, migrated Postgres named by SHARE_TEST_DATABASE_URL
// and is skipped without one.
//
// The access check of share_document and unshare_document must see the
// document as it is under the row lock: an editor the owner demotes at the
// same moment must not change anyone's role afterwards (issue 7).
const url = process.env.SHARE_TEST_DATABASE_URL
if (url) process.env.DATABASE_URL = url

const { db } = await import("@/lib/db")
const { sql } = await import("drizzle-orm")
const documents = await import("@/lib/actions/documents")

const tag = randomBytes(3).toString("hex")
let ownerId = ""
let editorId = ""
let memberId = ""
let documentId = ""

const addUser = async (name: string) => {
  const [row] = (
    await db.execute(sql`
      insert into users (name, email, email_verified)
      values (${name}, ${`${name}-${tag}@example.test`}, true)
      returning id`)
  ).rows as { id: string }[]
  return row.id
}

beforeAll(async () => {
  if (!url) return
  ownerId = await addUser("owner")
  editorId = await addUser("editor")
  memberId = await addUser("member")
})

afterAll(async () => {
  if (!url) return
  await db.execute(
    sql`delete from users where id in (${ownerId}, ${editorId}, ${memberId})`
  )
})

const freshDocument = async () => {
  const [doc] = (
    await db.execute(sql`
      insert into documents (name, owner_id) values ('Share test', ${ownerId})
      returning id`)
  ).rows as { id: string }[]
  documentId = doc.id
  await db.execute(sql`
    insert into document_grants (document_id, user_id, role, granted_by)
    values (${documentId}, ${editorId}, 'edit', ${ownerId}),
      (${documentId}, ${memberId}, 'view', ${ownerId})`)
}

const memberRole = async () => {
  const [row] = (
    await db.execute(sql`
      select role from document_grants
      where document_id = ${documentId} and user_id = ${memberId}`)
  ).rows as { role: string }[]
  return row?.role ?? null
}

/** Waits until another session of this database waits on a lock. */
const waitForBlocked = async (owner: Client) => {
  for (let i = 0; i < 300; i++) {
    const { rows } = await owner.query(
      `select count(*)::int as waiting from pg_stat_activity
       where wait_event_type = 'Lock' and pid <> pg_backend_pid()
         and datname = current_database()`
    )
    if (rows[0].waiting > 0) return
    await Bun.sleep(10)
  }
  throw new Error("the action never waited on the document's lock")
}

/** Runs `act` while another session holds the document's row lock, then
 * demotes the editor to view in that session and lets go. */
const raceDemotion = async (act: () => Promise<unknown>) => {
  const owner = new Client({ connectionString: url })
  await owner.connect()
  try {
    await owner.query("begin")
    await owner.query("select id from documents where id = $1 for update", [
      documentId,
    ])
    const pending = act().then(
      () => null,
      (error: unknown) => error
    )
    // Wait until the editor's action is blocked on the row lock, so its
    // access was read before the demotion commits.
    await waitForBlocked(owner)
    await owner.query(
      "update document_grants set role = 'view' where document_id = $1 and user_id = $2",
      [documentId, editorId]
    )
    await owner.query("commit")
    return await pending
  } finally {
    await owner.end()
  }
}

const editor = () => ({ userId: editorId, via: "web" as const })

test.skipIf(!url)(
  "an editor demoted while sharing cannot change a member's role",
  async () => {
    await freshDocument()
    const error = await raceDemotion(() =>
      documents.shareDocument.run(editor(), {
        id: documentId,
        memberId,
        role: "comment",
      })
    )
    expect(error).toBeInstanceOf(Error)
    expect(await memberRole()).toBe("view")
  }
)

test.skipIf(!url)(
  "an editor demoted while unsharing cannot remove a member",
  async () => {
    await freshDocument()
    const error = await raceDemotion(() =>
      documents.unshareDocument.run(editor(), {
        id: documentId,
        userId: memberId,
      })
    )
    expect(error).toBeInstanceOf(Error)
    expect(await memberRole()).toBe("view")
  }
)

test.skipIf(!url)(
  "sharing a document deleted after the access check says it is missing",
  async () => {
    await freshDocument()
    const owner = new Client({ connectionString: url })
    await owner.connect()
    try {
      await owner.query("begin")
      await owner.query("select id from documents where id = $1 for update", [
        documentId,
      ])
      const pending = documents.shareDocument
        .run(editor(), { id: documentId, memberId, role: "comment" })
        .then(
          () => null,
          (error: unknown) => error
        )
      await waitForBlocked(owner)
      await owner.query("delete from documents where id = $1", [documentId])
      await owner.query("commit")
      const error = await pending
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toBe("找不到這份文件")
    } finally {
      await owner.end()
    }
  }
)

test.skipIf(!url)(
  "get_document hides a document that has no version yet",
  async () => {
    await freshDocument()
    const owner = { userId: ownerId, via: "mcp" as const }
    expect(
      await documents.getDocument.run(owner, { id: documentId })
    ).toBeNull()
  }
)
