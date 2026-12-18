import { asc, eq, sql } from "drizzle-orm"

import type { Tx } from "@/lib/actions/documents"
import { db } from "@/lib/db"
import { documentFileDeletions, documents } from "@/lib/db/schema"
import { deleteDocumentFiles } from "@/lib/nextcloud"
import { emitErrorLog } from "@/lib/otel"

// A deleted document's row goes first and its Nextcloud folder after, so a
// member never opens a document whose files are gone. When Nextcloud fails
// that DELETE, the folder would stay for good; instead its id waits in
// document_file_deletions and the folder is deleted again later.

/** How many waiting folders one retry deletes, so a request stays short. */
const RETRY_BATCH = 5

/** Notes that this document's folder must go. Write it in the transaction
 * that deletes the row, so the two commit together. */
export async function queueFileDeletion(conn: Tx | typeof db, id: string) {
  await conn
    .insert(documentFileDeletions)
    .values({ documentId: id })
    .onConflictDoNothing()
}

/** Deletes the folder and its waiting row; false when Nextcloud fails, and
 * the row then moves behind the others, so one folder that keeps failing
 * does not hold up the rest. Never throws. */
export async function deleteFilesNow(id: string) {
  try {
    await deleteDocumentFiles(id)
  } catch (error) {
    emitErrorLog(error, { "viewer.document_id": id, "viewer.retry": true })
    await db
      .update(documentFileDeletions)
      .set({ createdAt: new Date() })
      .where(eq(documentFileDeletions.documentId, id))
      .catch(() => {})
    return false
  }
  try {
    await db
      .delete(documentFileDeletions)
      .where(eq(documentFileDeletions.documentId, id))
  } catch (error) {
    // The folder is gone; a row left here only costs one more DELETE.
    emitErrorLog(error, { "viewer.document_id": id, "viewer.retry": true })
  }
  return true
}

/** True when the document's row exists; then its waiting row is dropped,
 * under the document's lock, which delete_document takes too, so a delete
 * that commits meanwhile queues the folder again after this. */
async function stillLive(id: string) {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${"document:" + id}))`
    )
    const [live] = await tx
      .select({ id: documents.id })
      .from(documents)
      .where(eq(documents.id, id))
    if (live)
      await tx
        .delete(documentFileDeletions)
        .where(eq(documentFileDeletions.documentId, id))
    return Boolean(live)
  })
}

/** Deletes the oldest waiting folders. A waiting id whose document row
 * exists is dropped from the queue and its folder kept: the queue never
 * removes files a document still uses. Stops at the first failure, since
 * Nextcloud is then likely down. Never throws. */
export async function retryFileDeletions() {
  try {
    const waiting = await db
      .select({ id: documentFileDeletions.documentId })
      .from(documentFileDeletions)
      .orderBy(asc(documentFileDeletions.createdAt))
      .limit(RETRY_BATCH)
    for (const { id } of waiting) {
      if (await stillLive(id)) continue
      if (!(await deleteFilesNow(id))) return
    }
  } catch (error) {
    emitErrorLog(error, { "viewer.retry": true })
  }
}
