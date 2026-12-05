import Link from "next/link"
import { redirect } from "next/navigation"

import { StatusPage } from "@/components/status-page"
import { buttonVariants } from "@/components/ui/button"
import { ViewerShell } from "@/components/viewer-shell"
import { runAction } from "@/lib/actions/define"
import { getDocument } from "@/lib/actions/documents"
import { guestLinkInfo } from "@/lib/actions/guests"
import { getSession } from "@/lib/auth/session"

import { GuestJoin } from "./guest-join"

export const dynamic = "force-dynamic"

// The way in for someone without a lab account. The secret in the link is
// their password. A member who may open the document goes straight to it;
// one who may not is told to ask for access, not shown a missing page. A
// member never joins as the link's guest: their access comes from grants.
export default async function GuestPage({ params }: PageProps<"/g/[secret]">) {
  const { secret } = await params
  let link: { documentId: string; name: string }
  try {
    link = await runAction(
      guestLinkInfo,
      { userId: "", via: "web" },
      { secret }
    )
  } catch {
    return (
      <ViewerShell layout="spotlight" actions={null}>
        <StatusPage title="這個訪客連結無效或已過期" />
      </ViewerShell>
    )
  }
  const session = await getSession()
  if (session && !session.user.guestLinkId) {
    const doc = await runAction(
      getDocument,
      { userId: session.user.id, via: "web" },
      { id: link.documentId }
    )
    if (doc) redirect(`/d/${link.documentId}`)
    return (
      <ViewerShell layout="spotlight" actions={null}>
        <StatusPage
          title={`「${link.name}」還沒分享給你，請向擁有者要權限`}
          action={
            <Link href="/" className={buttonVariants()}>
              回到首頁
            </Link>
          }
        />
      </ViewerShell>
    )
  }
  return (
    <ViewerShell layout="spotlight" actions={null}>
      <GuestJoin secret={secret} name={link.name} />
    </ViewerShell>
  )
}
