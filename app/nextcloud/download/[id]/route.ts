import { runAction } from "@/lib/actions/define"
import { takeNextcloudDownload } from "@/lib/actions/nextcloud-files"

// A download URL from download_nextcloud_file: the one route that serves a
// file without a viewer session. The secret travels in the authorization
// header, never in the URL, so access logs and spans that record paths
// see only the download id. Single use, short-lived, bound to one member
// and one unchanged file; every refusal is the same 404.
export async function GET(
  request: Request,
  { params }: RouteContext<"/nextcloud/download/[id]">
) {
  const { id } = await params
  const secret = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(
    request.headers.get("authorization") ?? ""
  )?.[1]
  const refused = () =>
    new Response("Not found", {
      status: 404,
      headers: { "cache-control": "no-store" },
    })
  if (!secret || !/^[0-9a-fA-F-]{36}$/.test(id)) return refused()
  let file: Awaited<ReturnType<typeof takeNextcloudDownload.run>>
  try {
    file = await runAction(
      takeNextcloudDownload,
      { userId: "", via: "mcp" },
      { id, secret }
    )
  } catch {
    return refused()
  }
  // Raw bytes only: never rendered on the viewer's origin.
  const headers = new Headers({
    "content-type": "application/octet-stream",
    "content-disposition": "attachment",
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
  })
  if (file.length) headers.set("content-length", file.length)
  return new Response(file.body, { headers })
}
