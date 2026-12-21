import { and, desc, eq, sql } from "drizzle-orm"
import { z } from "zod"

import { accessTo, requireAccess } from "@/lib/actions/access"
import { withCloud } from "@/lib/actions/cloud-token"
import { defineAction } from "@/lib/actions/define"
import {
  MAX_DOCUMENT_BYTES,
  storeVersion,
  type Tx,
} from "@/lib/actions/documents"
import { db } from "@/lib/db"
import { account, cloudTokens, documents, user } from "@/lib/db/schema"
import {
  canLinkCloud,
  cloudFileInfo,
  downloadCloudFile,
  exchangeCode,
  listCloudFolder,
  revokeToken,
  TokenRevoked,
} from "@/lib/cloud"
import { seal, unseal } from "@/lib/seal"

// The lab's own cloud (portal.winlab.tw/cloud): link it once (Keycloak
// consent through /cloud/connect), then browse its folders and open a PDF,
// Word, PowerPoint, Excel or CSV file as a document. The viewer reads the cloud with
// the member's own access and never writes to it. A cloud file never
// changes (a new upload is a new file), so it binds to one document by its
// id at import and needs no version check. Who may open the document is
// decided here, like any other.

const KINDS = /\.(pdf|docx|pptx|xlsx|csv)$/i
const id = z.uuid().transform((value) => value.toLowerCase())

export const cloudStatus = defineAction({
  name: "cloud_status",
  title: "雲端連結狀態",
  description:
    "Whether the member has linked the lab cloud (portal.winlab.tw/cloud) to the viewer, and whether the viewer can link it at all. Linking happens in the browser at /cloud/connect.",
  kind: "query",
  input: z.object({}),
  run: async (actor) => {
    const [row] = await db
      .select({ refreshExpiresAt: cloudTokens.refreshExpiresAt })
      .from(cloudTokens)
      .where(eq(cloudTokens.userId, actor.userId))
    return {
      available: canLinkCloud(),
      linked: !!row && row.refreshExpiresAt.getTime() > Date.now(),
    }
  },
})

export const linkCloud = defineAction({
  name: "link_cloud",
  title: "連結雲端",
  description:
    "Finishes linking the lab cloud with the code Keycloak returned to /cloud/callback.",
  kind: "mutation",
  mcpExcludedBecause:
    "the code comes from Keycloak's consent page in the member's browser; an agent starts linking by sending the member to /cloud/connect",
  input: z.object({
    code: z.string().min(1).max(2000),
    verifier: z.string().min(43).max(128),
  }),
  run: async (actor, { code, verifier }) => {
    const token = await exchangeCode(code, verifier).catch((error) => {
      if (error instanceof TokenRevoked)
        throw new Error("沒有授權雲端檔案，請再試一次")
      throw error
    })
    // Keycloak signs in whoever is at the browser: only the member's own
    // account may be linked to the member.
    const [own] = await db
      .select({ sub: account.accountId })
      .from(account)
      .where(
        and(
          eq(account.userId, actor.userId),
          eq(account.providerId, "keycloak")
        )
      )
    if (own?.sub !== token.sub) {
      await revokeToken(token.refreshToken)
      throw new Error("請用你自己的實驗室帳號連結雲端")
    }
    const values = {
      sub: token.sub,
      accessToken: seal(token.accessToken),
      refreshToken: seal(token.refreshToken),
      expiresAt: token.expiresAt,
      refreshExpiresAt: token.refreshExpiresAt,
      updatedAt: new Date(),
    }
    await db
      .insert(cloudTokens)
      .values({ userId: actor.userId, ...values })
      .onConflictDoUpdate({ target: cloudTokens.userId, set: values })
    return { linked: true }
  },
})

export const unlinkCloud = defineAction({
  name: "unlink_cloud",
  title: "解除雲端連結",
  description:
    "Forgets the member's lab cloud link and ends it at Keycloak. Documents already imported stay, with the same access.",
  kind: "mutation",
  destructive: true,
  input: z.object({}),
  run: async (actor) => {
    const [row] = await db
      .delete(cloudTokens)
      .where(eq(cloudTokens.userId, actor.userId))
      .returning({ refreshToken: cloudTokens.refreshToken })
    if (row) {
      let refresh: string | null = null
      try {
        refresh = unseal(row.refreshToken)
      } catch {}
      if (refresh) await revokeToken(refresh)
    }
    return { unlinked: true }
  },
})

export const listCloudFiles = defineAction({
  name: "list_cloud_files",
  title: "雲端檔案",
  description:
    "One folder of the member's lab cloud (portal.winlab.tw/cloud): its folders and the PDF, Word, PowerPoint, Excel (xlsx) and CSV files the viewer can open, each with id, name, kind, size and modified time. folder null (default) is the top of the member's own files; \"shared\" lists what others shared with them (with owner). trail is the way down to the folder. Needs a linked cloud (cloud_status).",
  kind: "query",
  input: z.object({
    folder: z
      .union([id, z.literal("shared")])
      .nullable()
      .default(null),
  }),
  run: async (actor, { folder }) => {
    const listed = await withCloud(actor, (token) =>
      listCloudFolder(token, folder)
    )
    return {
      trail: listed.trail,
      entries: listed.entries.filter(
        (entry) => entry.kind === "folder" || KINDS.test(entry.name)
      ),
    }
  },
})

export const importCloudFile = defineAction({
  name: "import_cloud_file",
  title: "從雲端打開",
  description:
    "Opens a PDF, Word, PowerPoint, Excel (xlsx) or CSV file from the member's lab cloud by its id (from list_cloud_files) as a document the member owns. A cloud file is bound to one document: opening it again opens that document when the member has access to it in the viewer, and is refused otherwise (its owner shares it with share_document). With documentId the file becomes the next version of that document instead (needs edit access). Returns the document id, its version and unchanged when nothing new was stored.",
  kind: "mutation",
  input: z.object({ id, documentId: id.optional() }),
  run: async (actor, input) => {
    if (input.documentId) await requireAccess(actor, input.documentId, "edit")
    return withCloud(actor, async (token) => {
      const info = await cloudFileInfo(token, input.id)
      if (info.kind !== "file" || !KINDS.test(info.name))
        throw new Error("只能打開 PDF、Word、PowerPoint、Excel 或 CSV")
      if (info.size > MAX_DOCUMENT_BYTES) throw new Error("檔案太大")
      const store = async (documentId?: string, within?: Tx) => {
        const file = await downloadCloudFile(
          token,
          input.id,
          MAX_DOCUMENT_BYTES
        )
        const stored = await storeVersion(actor, {
          body: file.body,
          fileName: file.name,
          documentId,
          within,
          cloud: documentId ? undefined : { fileId: input.id },
        })
        return { ...stored, unchanged: false }
      }
      if (input.documentId) return store(input.documentId)

      // One import of a file at a time, so members opening it together
      // make one document, not one each.
      for (let attempt = 0; attempt < 120; attempt++) {
        const result = await db.transaction(async (tx) => {
          const [{ locked }] = (
            await tx.execute<{ locked: boolean }>(
              sql`select pg_try_advisory_xact_lock(hashtext(${"cloud:" + input.id})) as locked`
            )
          ).rows
          if (!locked) return null
          const [doc] = await tx
            .select({ id: documents.id, version: documents.latestVersion })
            .from(documents)
            .where(eq(documents.cloudFileId, input.id))
            .orderBy(desc(documents.createdAt))
            .limit(1)
          if (!doc) return store(undefined, tx)
          // The cloud just let them read the file, so naming the document's
          // owner tells them nothing they could not see there.
          if (!(await accessTo(actor, doc.id))) {
            const [owner] = await tx
              .select({ name: user.name })
              .from(documents)
              .innerJoin(user, eq(user.id, documents.ownerId))
              .where(eq(documents.id, doc.id))
            throw new Error(
              `這份檔案已經在 Viewer，請${owner?.name ?? "擁有者"}共用給你`
            )
          }
          return { id: doc.id, version: doc.version, unchanged: true }
        })
        if (result) return result
        await new Promise((resolve) => setTimeout(resolve, 1000))
      }
      throw new Error("這份檔案正在匯入，請稍後再打開")
    })
  },
})
