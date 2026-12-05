import { redirect } from "next/navigation"

import { DocumentGrid } from "@/components/document-grid"
import { ViewerShell } from "@/components/viewer-shell"
import { runAction } from "@/lib/actions/define"
import { listDocuments } from "@/lib/actions/documents"
import { whoami } from "@/lib/actions/users"
import { requireActor } from "@/lib/auth/session"

export const dynamic = "force-dynamic"

// The member's documents and the ones they can open through sharing or
// Nextcloud, newest change first, under 全部, 我的 and 共用給我 tabs. The
// app's only page: no title (the breadcrumb names it), and 上傳 takes the
// top right corner, where pages would be.
export default async function Home() {
  const actor = await requireActor("/")
  // A guest has one document and no list.
  const me = await runAction(whoami, actor, {})
  if (me.guestDocumentId) redirect(`/d/${me.guestDocumentId}`)
  const documents = await runAction(listDocuments, actor, {})
  return (
    <ViewerShell layout="wide">
      <div className="mx-auto w-full max-w-6xl">
        <DocumentGrid documents={documents} />
      </div>
    </ViewerShell>
  )
}
