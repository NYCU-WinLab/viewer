import { notFound } from "next/navigation"

import { ArticleReader } from "@/components/article/article-reader"
import { DocumentActions } from "@/components/reader/document-actions"
import { PresenceProvider, Viewers } from "@/components/reader/presence"
import { Reader } from "@/components/reader/reader"
import { isPageMark, isTextMark } from "@/components/reader/types"
import { SheetView } from "@/components/sheet/sheet-view"
import { ViewerShell } from "@/components/viewer-shell"
import { atLeast } from "@/lib/actions/access"
import { getArticle } from "@/lib/actions/articles"
import { listAnnotations } from "@/lib/actions/annotations"
import { isGuest, runAction } from "@/lib/actions/define"
import {
  getDocument,
  isSheet,
  listDocumentPeople,
} from "@/lib/actions/documents"
import { getWorkbook } from "@/lib/actions/sheets"
import { getSession, requireActor } from "@/lib/auth/session"
import { claudeReady } from "@/lib/anthropic"
import { ocrReady } from "@/lib/ocr"
import { avatarUrl } from "@/lib/portal"

export const dynamic = "force-dynamic"

// One document, read and marked together. ?v=<n> opens an older version;
// without it, the newest. ?view=article reads a PDF as an article.
export default async function DocumentPage({
  params,
  searchParams,
}: PageProps<"/d/[id]">) {
  const { id } = await params
  const { v, view } = (await searchParams) as { v?: string; view?: string }
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound()
  const actor = await requireActor(`/d/${id}`)
  const doc = await runAction(getDocument, actor, { id })
  if (!doc || doc.latestVersion === 0) notFound()
  const asked = Number(v)
  const version = doc.versions.some((x) => x.number === asked)
    ? asked
    : doc.latestVersion
  const [marks, people] = await Promise.all([
    runAction(listAnnotations, actor, { id, version }),
    runAction(listDocumentPeople, actor, { id }),
  ])
  const kind = doc.versions.find((x) => x.number === version)?.kind
  const workbook =
    kind && isSheet(kind)
      ? await runAction(getWorkbook, actor, { id, version })
      : null
  const canRead = ocrReady() && kind === "pdf"
  const article =
    canRead && view === "article"
      ? await runAction(getArticle, actor, { id, version })
      : undefined
  const session = await getSession()
  const me = {
    userId: actor.userId,
    name: session?.user.name ?? "",
    image: session ? avatarUrl(session.user) : null,
  }

  const documentActions = (
    <DocumentActions
      documentId={id}
      version={version}
      versions={doc.versions}
      canEdit={atLeast(doc.access, "edit")}
      isOwner={doc.access === "owner"}
      nextcloud={doc.nextcloud}
    />
  )

  return (
    <PresenceProvider documentId={id} me={me}>
      <ViewerShell
        layout="wide"
        page={{ label: doc.name, href: `/d/${id}`, tip: doc.ownerName }}
        actions={<Viewers />}
      >
        {workbook ? (
          <SheetView
            documentId={id}
            version={version}
            workbook={workbook}
            actions={documentActions}
          />
        ) : article !== undefined ? (
          <ArticleReader
            key={version}
            documentId={id}
            version={version}
            article={article}
            canStart={!(await isGuest(actor.userId))}
            marks={marks.filter(isTextMark)}
            canComment={atLeast(doc.access, "comment")}
            canManage={atLeast(doc.access, "edit")}
            canAsk={claudeReady()}
            people={people
              .filter((person) => person.userId !== actor.userId)
              .map((person) => person.name)}
            actions={documentActions}
          />
        ) : (
          <Reader
            key={version}
            canRead={canRead}
            documentId={id}
            version={version}
            marks={marks.filter(isPageMark)}
            canComment={atLeast(doc.access, "comment")}
            canManage={atLeast(doc.access, "edit")}
            canAsk={claudeReady()}
            people={people
              .filter((person) => person.userId !== actor.userId)
              .map((person) => person.name)}
            actions={documentActions}
          />
        )}
      </ViewerShell>
    </PresenceProvider>
  )
}
