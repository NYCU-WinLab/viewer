import { headers } from "next/headers"
import { redirect } from "next/navigation"

import type { Actor } from "@/lib/actions/define"
import { auth } from "@/lib/auth"
import { guestStillIn } from "@/lib/auth/guest"
import { isLabMember } from "@/lib/auth/member"

/** The signed-in member's or guest's session, or null. Reads cookies, so
 * server only. */
export async function getSession() {
  const session = await auth.api.getSession({ headers: await headers() })
  // A guest whose link was revoked or ran out is signed out here.
  const linkId = session?.user.guestLinkId
  if (linkId)
    return (await guestStillIn(session.user.id, linkId)) ? session : null
  if (!session) return null
  // A member Keycloak no longer lists as enabled is signed out here.
  // While Keycloak cannot be reached, a valid cookie session is trusted (the
  // check runs again once it answers); /mcp still fails closed.
  try {
    return (await isLabMember(session.user.id)) ? session : null
  } catch (error) {
    console.error(
      "Keycloak membership check failed, trusting the session",
      error
    )
    return session
  }
}

/** The member a page acts as; sends anyone signed out to /sign-in. */
export async function requireActor(next = "/"): Promise<Actor> {
  const session = await getSession()
  if (!session) redirect(`/sign-in?next=${encodeURIComponent(next)}`)
  return { userId: session.user.id, via: "web" }
}
