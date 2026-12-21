"use client"

import { useRouter } from "next/navigation"
import * as React from "react"
import { toast } from "sonner"

import { importFromCloud, importFromNextcloud } from "@/app/actions"
import { Button } from "@/components/ui/button"

// The file's name and one button: import it (or open the document it
// became) and go there. auto starts at once, as inside Nextcloud and from
// the portal's cloud. A Nextcloud file comes by its path, a lab cloud file
// by its id.
export function ImportNow({
  path,
  cloudId,
  auto,
}: { auto?: boolean } & (
  { path: string; cloudId?: never } | { cloudId: string; path?: never }
)) {
  const router = useRouter()
  const [busy, setBusy] = React.useState(!!auto)
  const name = path ? (path.split("/").pop() ?? path) : "雲端檔案"
  const open = React.useCallback(async () => {
    setBusy(true)
    const result = cloudId
      ? await importFromCloud({ id: cloudId })
      : await importFromNextcloud({ path })
    if (!result.data) {
      toast.error(result.error ?? "匯入失敗")
      setBusy(false)
      return
    }
    router.replace(`/d/${result.data.id}`)
  }, [path, cloudId, router])
  const started = React.useRef(false)
  React.useEffect(() => {
    if (!auto || started.current) return
    started.current = true
    void open()
  }, [auto, open])
  return (
    <div className="flex flex-col items-center gap-12 text-center">
      <h1 className="text-title font-medium break-all">{name}</h1>
      <Button disabled={busy} onClick={open}>
        {busy ? "轉檔中…" : "在 Viewer 打開"}
      </Button>
    </div>
  )
}
