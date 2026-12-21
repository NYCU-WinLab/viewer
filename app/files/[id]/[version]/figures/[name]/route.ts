import { figureName } from "@/lib/actions/articles"
import { runAction } from "@/lib/actions/define"
import { getDocumentPdf } from "@/lib/actions/documents"
import { getSession } from "@/lib/auth/session"
import { getDocumentFile } from "@/lib/nextcloud"

// One figure image of a version's article. Whoever may read the version's
// PDF may see its figures: the same check, then the file from Nextcloud.
export async function GET(
  request: Request,
  { params }: RouteContext<"/files/[id]/[version]/figures/[name]">
) {
  const { version, name } = await params
  const id = (await params).id.toLowerCase()
  const number = Number(version)
  const file = name.match(figureName)
  if (
    !/^[0-9a-f-]{36}$/.test(id) ||
    !Number.isInteger(number) ||
    number < 1 ||
    !file ||
    Number(file[1]) !== number
  )
    return new Response("Not found", { status: 404 })
  const session = await getSession()
  if (!session) return new Response("Sign in first", { status: 401 })
  const found = await runAction(
    getDocumentPdf,
    { userId: session.user.id, via: "web" },
    { id, version: number }
  )
  if (!found || found.sheet) return new Response("Not found", { status: 404 })
  const etag = `"${id}-${name}"`
  const cache = {
    "cache-control": "private, no-cache",
    etag,
    "x-content-type-options": "nosniff",
  }
  if (request.headers.get("if-none-match") === etag)
    return new Response(null, { status: 304, headers: cache })
  const response = await getDocumentFile(id, name)
  if (!response) return new Response("Not found", { status: 404 })
  const type = file[2] === "png" ? "image/png" : "image/jpeg"
  return new Response(response.body, {
    headers: { "content-type": type, ...cache },
  })
}
