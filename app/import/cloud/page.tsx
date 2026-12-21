import Link from "next/link"
import { redirect } from "next/navigation"

import { ImportNow } from "@/app/import/nextcloud/import-now"
import { StatusPage } from "@/components/status-page"
import { Button } from "@/components/ui/button"
import { ViewerShell } from "@/components/viewer-shell"
import { runAction } from "@/lib/actions/define"
import { cloudStatus } from "@/lib/actions/cloud"
import { requireActor } from "@/lib/auth/session"

export const dynamic = "force-dynamic"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Where the portal's cloud sends a document to open here (portal issue 785):
// /import/cloud?id=<cloud file id>. A member who has not linked the cloud
// links it first and comes back; then the file is imported (or the document
// it became is opened) at once.
export default async function ImportCloudPage({
  searchParams,
}: PageProps<"/import/cloud">) {
  const query = await searchParams
  const id = typeof query.id === "string" ? query.id : ""
  const problem = typeof query.cloud === "string" ? query.cloud : ""
  const self = `/import/cloud?${new URLSearchParams({ id })}`
  const actor = await requireActor(self)
  if (!UUID.test(id))
    return (
      <ViewerShell layout="spotlight" actions={null}>
        <StatusPage title="沒有指定檔案" />
      </ViewerShell>
    )
  const status = await runAction(cloudStatus, actor, {})
  if (!status.available)
    return (
      <ViewerShell layout="spotlight" actions={null}>
        <StatusPage title="雲端連結還沒設定" />
      </ViewerShell>
    )
  if (!status.linked && !problem)
    redirect(`/cloud/connect?${new URLSearchParams({ next: self })}`)
  return (
    <ViewerShell layout="spotlight" actions={null}>
      {status.linked ? (
        <ImportNow cloudId={id} auto />
      ) : (
        <StatusPage
          title={problem}
          action={
            <Button
              render={
                <Link
                  href={`/cloud/connect?${new URLSearchParams({ next: self })}`}
                />
              }
            >
              連結雲端
            </Button>
          }
        />
      )}
    </ViewerShell>
  )
}
