import { eq } from "drizzle-orm"

import type { Actor } from "@/lib/actions/define"
import { db } from "@/lib/db"
import { cloudTokens } from "@/lib/db/schema"
import { type CloudToken, refreshToken, TokenRevoked } from "@/lib/cloud"
import { seal, unseal } from "@/lib/seal"

/** The member has no working link to the lab cloud: never linked, or the
 * link stopped working and was removed. */
export class CloudNotLinked extends Error {}

/** The member's access token, refreshed when it has expired. Keycloak
 * rotates the refresh token on use, so the row stays locked meanwhile. A
 * refresh Keycloak refuses, or one past its own expiry, unlinks the member
 * (the delete commits before the error); a timeout or server error keeps
 * the link for the next try. */
export async function cloudTokenOf(actor: Actor): Promise<string> {
  const result = await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(cloudTokens)
      .where(eq(cloudTokens.userId, actor.userId))
      .for("update")
    if (!row) throw new CloudNotLinked("還沒連結雲端")
    const forget = () =>
      tx.delete(cloudTokens).where(eq(cloudTokens.userId, actor.userId))
    // Sealed under an older BETTER_AUTH_SECRET: the member links again.
    let saved: { access: string; refresh: string }
    try {
      saved = {
        access: unseal(row.accessToken),
        refresh: unseal(row.refreshToken),
      }
    } catch {
      await forget()
      return null
    }
    if (row.expiresAt.getTime() > Date.now()) return saved.access
    if (row.refreshExpiresAt.getTime() <= Date.now()) {
      await forget()
      return null
    }
    let fresh: CloudToken
    try {
      fresh = await refreshToken(saved.refresh)
    } catch (error) {
      if (!(error instanceof TokenRevoked))
        throw new Error("暫時連不上雲端，請稍後再試")
      await forget()
      return null
    }
    // A refresh never changes whose account it is.
    if (fresh.sub !== row.sub) {
      await forget()
      return null
    }
    await tx
      .update(cloudTokens)
      .set({
        accessToken: seal(fresh.accessToken),
        refreshToken: seal(fresh.refreshToken),
        expiresAt: fresh.expiresAt,
        refreshExpiresAt: fresh.refreshExpiresAt,
        updatedAt: new Date(),
      })
      .where(eq(cloudTokens.userId, actor.userId))
    return fresh.accessToken
  })
  if (!result) throw new CloudNotLinked("雲端連結已失效，請重新連結")
  return result
}

/** Runs work with the member's token; when the portal refuses the token
 * (consent withdrawn, scope taken away, left the lab), forgets the link so
 * the page offers to link again. */
export async function withCloud<T>(
  actor: Actor,
  work: (token: string) => Promise<T>
): Promise<T> {
  const token = await cloudTokenOf(actor)
  try {
    return await work(token)
  } catch (error) {
    if (!(error instanceof TokenRevoked)) throw error
    await db.delete(cloudTokens).where(eq(cloudTokens.userId, actor.userId))
    throw new CloudNotLinked("雲端連結已失效，請重新連結")
  }
}
