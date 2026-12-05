import type { BetterAuthPlugin } from "better-auth"
import { createAuthMiddleware } from "better-auth/api"
import { expireCookie, setSessionCookie } from "better-auth/cookies"

// A guest session sets Better Auth's dont_remember cookie (lib/auth/guest.ts)
// so it ends with its link. Better Auth's OAuth callback reads that cookie
// when it signs a member in, so a member who signs in through Keycloak in
// the same browser would get a session that ends when the browser closes
// and never refreshes until the guest link would have run out. After a
// Keycloak sign-in, set the member's session cookie as a remembered one and
// expire the guest's cookie.
export const memberSignIn = () =>
  ({
    id: "member-sign-in",
    hooks: {
      after: [
        {
          matcher: (ctx) => ctx.path === "/callback/:id",
          handler: createAuthMiddleware(async (ctx) => {
            const session = ctx.context.newSession
            if (!session) return
            // Guests never sign in through Keycloak; keep theirs as set.
            if ((session.user as { guestLinkId?: string | null }).guestLinkId)
              return
            const cookie = ctx.context.authCookies.dontRememberToken
            const guestCookie = await ctx.getSignedCookie(
              cookie.name,
              ctx.context.secret
            )
            if (!guestCookie) return
            await setSessionCookie(ctx, session, false)
            expireCookie(ctx, cookie)
          }),
        },
      ],
    },
  }) satisfies BetterAuthPlugin
