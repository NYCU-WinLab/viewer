import { cimd } from "@better-auth/cimd"
import { fetchClientMetadataResource } from "@better-auth/cimd/node"
import { mcp } from "@better-auth/mcp"
import { betterAuth } from "better-auth"
import { drizzleAdapter } from "better-auth/adapters/drizzle"
import { nextCookies } from "better-auth/next-js"
import { genericOAuth, jwt } from "better-auth/plugins"

import { memberSignIn } from "@/lib/auth/member-sign-in"
import { baseURL, mcpResource } from "@/lib/auth/resource"
import { db } from "@/lib/db"
import * as schema from "@/lib/db/schema"

export { mcpResource }

// Keycloak (auth.winlab.tw, realm winlab) is the only way in: there are no
// passwords here. Better Auth's own MCP authorization server (mcp, cimd)
// only serves clients that connected before the move to Keycloak: new MCP
// sign-ins go through /oauth/* (lib/auth/mcp-oauth.ts).
export const auth = betterAuth({
  baseURL,
  secret: process.env.BETTER_AUTH_SECRET,
  // An error from Better Auth's own endpoints (an MCP client still signing in
  // the old way) lands on a page that says to connect again.
  onAPIError: { errorURL: new URL("/oauth/error", baseURL).toString() },
  database: drizzleAdapter(db, { provider: "pg", schema }),
  // A function, not "uuid": with "uuid" the adapter swaps out ids Better
  // Auth sets on purpose (replay-store keys), and replay checks never fire.
  advanced: { database: { generateId: () => crypto.randomUUID() } },
  emailAndPassword: { enabled: false },
  // Name, email and username come only from Keycloak, on every sign-in.
  disabledPaths: ["/update-user", "/change-email"],
  // Keycloak is the only way in, so a new Keycloak account is a new member
  // even if it reuses an email: never merge it into an existing one.
  account: { accountLinking: { disableImplicitLinking: true } },
  user: {
    additionalFields: {
      // Keycloak preferred_username: the lab account name, e.g. "zyx1121".
      // Not input: false, which also drops it from the mapped profile.
      username: { type: "string", required: false },
      // A guest's link; never set from input (see lib/auth/guest.ts).
      guestLinkId: { type: "string", required: false, input: false },
    },
  },
  session: {
    // WinLab sign-in standard (wiki infra/sign-in): signed in for 30 days
    // without use, renewed once a day of use. Not tied to Keycloak's
    // 30-minute idle timeout; a member who leaves the lab is signed out by
    // getSession's member check instead.
    expiresIn: 30 * 24 * 60 * 60,
    updateAge: 24 * 60 * 60,
    cookieCache: { enabled: true, maxAge: 5 * 60 },
  },
  plugins: [
    genericOAuth({
      config: [
        {
          providerId: "keycloak",
          clientId: process.env.KEYCLOAK_CLIENT_ID!,
          clientSecret: process.env.KEYCLOAK_CLIENT_SECRET!,
          discoveryUrl: `${process.env.KEYCLOAK_ISSUER}/.well-known/openid-configuration`,
          // Keycloak 22+ rejects more; profile and email come back anyway.
          scopes: ["openid"],
          requireIdTokenVerification: true,
          // Runs on every sign-in, so a name changed in Keycloak follows.
          mapProfileToUser: (profile) => ({
            name:
              String(profile.chinese_name ?? "").trim() ||
              String(profile.name ?? "").trim() ||
              String(profile.preferred_username ?? ""),
            email: profile.email as string,
            emailVerified: Boolean(profile.email_verified),
            username: profile.preferred_username as string | undefined,
          }),
          overrideUserInfo: true,
        },
      ],
    }),
    jwt(),
    mcp({
      resource: mcpResource,
      loginPage: "/sign-in",
      consentPage: "/consent",
      scopes: ["openid", "profile", "email", "offline_access"],
      // CIMD is the 2026-07-28 way; DCR stays for clients that predate it.
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
    }),
    cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
    // Before nextCookies, which hands every cookie set so far to Next.
    memberSignIn(),
    nextCookies(),
  ],
})

export type Session = typeof auth.$Infer.Session
