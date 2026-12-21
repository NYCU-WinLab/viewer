import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core"

import type {
  ArticleStatus,
  Block,
  Glossary,
  TranslationStatus,
} from "@/lib/article/types"
import { user } from "@/lib/db/auth-schema"

// A document is what members open and comment on; its file changes over
// time, and each upload is a version. Files live in Nextcloud under
// <root>/<document id>/: v<n>.<ext> as uploaded and v<n>.pdf as shown.
export const documents = pgTable(
  "documents",
  {
    id: uuid().defaultRandom().primaryKey(),
    name: text().notNull(),
    ownerId: uuid()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** The newest version's number; 0 until the first one is ready. */
    latestVersion: integer().notNull().default(0),
    /** Where it came from in Nextcloud, when it was imported from there:
     * the Nextcloud account and the file's path in it. Importing the same
     * file again adds a version here instead of a new document. */
    nextcloudUser: text(),
    nextcloudPath: text(),
    // Nextcloud's own id of the file: the same after a rename or a move,
    // and for every member the file is shared with.
    nextcloudFileId: text(),
    // The lab cloud's (portal /cloud) id of the file it was imported from.
    // A file there never changes: a new upload is a new file.
    cloudFileId: text(),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index().on(table.ownerId),
    index().on(table.nextcloudUser, table.nextcloudPath),
    index().on(table.nextcloudFileId),
    index().on(table.cloudFileId),
  ]
)

export type DocumentKind = "pdf" | "docx" | "pptx" | "xlsx" | "csv"

export const documentVersions = pgTable(
  "document_versions",
  {
    id: uuid().defaultRandom().primaryKey(),
    documentId: uuid()
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    number: integer().notNull(),
    kind: text().$type<DocumentKind>().notNull(),
    /** The file name as uploaded, extension included. */
    fileName: text().notNull(),
    size: integer().notNull(),
    /** The Nextcloud file's ETag when this version was imported. */
    nextcloudEtag: text(),
    uploadedBy: uuid().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [unique().on(table.documentId, table.number)]
)

export type Role = "view" | "comment" | "edit"

// Who else may open a document, and what they may do: view reads, comment
// also marks and writes notes, edit also uploads versions and shares. The
// owner can do everything and has no row here.
export const documentGrants = pgTable(
  "document_grants",
  {
    documentId: uuid()
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    userId: uuid()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text().$type<Role>().notNull(),
    grantedBy: uuid().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.documentId, table.userId] }),
    index().on(table.userId),
  ]
)

/** When a member was last mailed about a share of a document. Kept when
 * the share is removed, so sharing again soon does not mail again. */
export const shareNotices = pgTable(
  "share_notices",
  {
    documentId: uuid()
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    userId: uuid()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    sentAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.documentId, table.userId] })]
)

export type Tool = "highlight" | "box" | "pen"

/** Where a mark sits, in page fractions (0 to 1 from the top left), so it
 * holds at any zoom. highlight: the selected lines' boxes; box: one box;
 * pen: one stroke's points. */
export type Geometry =
  | { rects: [number, number, number, number][] }
  | { points: [number, number][] }
  /** Words in the article view: offsets into one block's English text or
   * its Chinese translation. */
  | { text: TextSpan }

export type TextSpan = {
  block: string
  lang: "en" | "zh"
  start: number
  end: number
}

/** The text under a mark when there is any, to find it again in a newer
 * version: the exact words and a little context on each side. */
export type Quote = { exact: string; prefix: string; suffix: string }

// A mark on one page of one version. Its sticky note is the thread of
// comments on it.
export const annotations = pgTable(
  "annotations",
  {
    id: uuid().defaultRandom().primaryKey(),
    documentId: uuid()
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    versionId: uuid()
      .notNull()
      .references(() => documentVersions.id, { onDelete: "cascade" }),
    authorId: uuid().references(() => user.id, { onDelete: "set null" }),
    tool: text().$type<Tool>().notNull(),
    /** 1-based. */
    page: integer().notNull(),
    geometry: jsonb().$type<Geometry>().notNull(),
    quote: jsonb().$type<Quote>(),
    resolvedAt: timestamp({ withTimezone: true }),
    resolvedBy: uuid().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index().on(table.documentId)]
)

export const comments = pgTable(
  "comments",
  {
    id: uuid().defaultRandom().primaryKey(),
    annotationId: uuid()
      .notNull()
      .references(() => annotations.id, { onDelete: "cascade" }),
    authorId: uuid().references(() => user.id, { onDelete: "set null" }),
    body: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    editedAt: timestamp({ withTimezone: true }),
  },
  (table) => [index().on(table.annotationId)]
)

// Every earlier wording of an edited comment, so its changes can be shown.
export const commentRevisions = pgTable(
  "comment_revisions",
  {
    id: uuid().defaultRandom().primaryKey(),
    commentId: uuid()
      .notNull()
      .references(() => comments.id, { onDelete: "cascade" }),
    body: text().notNull(),
    /** When this wording was replaced. */
    replacedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index().on(table.commentId)]
)

export type GuestRole = "view" | "comment"

// A link that lets someone without a lab account into one document for a
// while, as view or comment, never more. The link carries a random secret;
// only its hash is kept here. Each person who comes in through it becomes a
// guest user (users.guest_link_id), named as they typed.
export const guestLinks = pgTable(
  "guest_links",
  {
    id: uuid().defaultRandom().primaryKey(),
    documentId: uuid()
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    secretHash: text().notNull().unique(),
    role: text().$type<GuestRole>().notNull(),
    /** Who the link is for, as its maker wrote it. */
    label: text().notNull().default(""),
    createdBy: uuid().references(() => user.id, { onDelete: "set null" }),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    revokedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index().on(table.documentId)]
)

// A member's Nextcloud connection (OAuth 2 against Nextcloud's oauth2 app),
// to browse and import their own files. Both tokens are sealed with a key
// derived from BETTER_AUTH_SECRET (lib/seal.ts); Nextcloud rotates the
// refresh token on every use, so a refresh holds this row's lock.
export const nextcloudTokens = pgTable("nextcloud_tokens", {
  userId: uuid()
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  /** The member's Nextcloud user id, from the token response. */
  nextcloudUser: text().notNull(),
  accessToken: text().notNull(),
  refreshToken: text().notNull(),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
})

// A member's link to the lab cloud (portal /cloud), through the viewer's
// portal /developers application on Keycloak with the scope cloud (portal
// issue 721). Both tokens are sealed (lib/seal.ts); Keycloak rotates the
// refresh token on use, so a refresh holds this row's lock. sub is the
// Keycloak account that consented: always the member's own.
export const cloudTokens = pgTable("cloud_tokens", {
  userId: uuid()
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  sub: text().notNull(),
  accessToken: text().notNull(),
  refreshToken: text().notNull(),
  expiresAt: timestamp({ withTimezone: true }).notNull(),
  refreshExpiresAt: timestamp({ withTimezone: true }).notNull(),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
})

// A version's PDF read as an article: the OCR service (llm.winlab.tw)
// turns its pages into markdown, which becomes blocks. Made once, the
// first time someone opens the article; the blocks never change after,
// so anything pointing at a block id keeps its place.
export const articles = pgTable("articles", {
  versionId: uuid()
    .primaryKey()
    .references(() => documentVersions.id, { onDelete: "cascade" }),
  status: text().$type<ArticleStatus>().notNull(),
  /** The OCR job until its result is stored, so a restarted server waits
   * for the same job instead of sending the paper again. */
  ocrJob: text(),
  /** The run that holds this article while it reads: only it writes, and
   * it touches updatedAt as it goes. Another run takes over only after
   * updatedAt has gone quiet. */
  worker: uuid(),
  /** Pages read so far and in all, while it runs. */
  pagesDone: integer().notNull().default(0),
  pages: integer().notNull().default(0),
  blocks: jsonb().$type<Block[]>(),
  /** Why it failed, in Chinese, for the reader. */
  error: text(),
  /** Chinese of each block that has words, by block id, written section
   * by section as Claude translates them. */
  translations: jsonb().$type<Record<string, string>>(),
  /** The paper's terms and the one Chinese name each gets everywhere. */
  glossary: jsonb().$type<Glossary>(),
  translationStatus: text().$type<TranslationStatus>(),
  startedBy: uuid().references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
})

// Whether the member lets agents read their Nextcloud files through the
// read-only tools (stat, read, extract, download, search, list all kinds).
// Off until the member turns it on in the web UI; never changed over MCP.
// folders, when not empty, are the only folders agents may read.
export const nextcloudAgentAccess = pgTable("nextcloud_agent_access", {
  userId: uuid()
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  enabled: boolean().notNull().default(false),
  folders: text().array().notNull().default([]),
  updatedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
})

// A pending download of one Nextcloud file for an agent: a bearer secret
// (only its hash is kept) that fetches that file once, for one member,
// while its etag stays the same and before it expires.
export const nextcloudDownloads = pgTable(
  "nextcloud_downloads",
  {
    id: uuid().defaultRandom().primaryKey(),
    secretHash: text().notNull().unique(),
    userId: uuid()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    fileId: text().notNull(),
    etag: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    usedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index().on(table.expiresAt)]
)

// Calls of the agent read tools per member and minute, for the rate limit.
// In Postgres because /mcp and the pages run separate module copies.
export const nextcloudAgentCalls = pgTable(
  "nextcloud_agent_calls",
  {
    userId: uuid()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    minute: timestamp({ withTimezone: true }).notNull(),
    calls: integer().notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.userId, table.minute] })]
)
