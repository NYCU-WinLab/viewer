"use client"

import { FileTextIcon, FolderIcon, UsersIcon } from "lucide-react"
import { usePathname } from "next/navigation"
import * as React from "react"
import { toast } from "sonner"

import { importFromCloud, loadCloudFiles, loadCloudStatus } from "@/app/actions"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { formatWhen } from "@/lib/when"

type Entry = {
  id: string
  name: string
  kind: "folder" | "file"
  size: number
  modified: string
  owner?: string
}

/** null: the top of the member's own files; "shared": what others shared. */
type Place = { id: string | null | "shared"; name: string }

const megabytes = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`

// The member's lab cloud (portal.winlab.tw/cloud), one folder at a time:
// folders open, a PDF, Word, PowerPoint, Excel or CSV file opens as a document (or,
// with documentId, becomes the next version). The top also offers what
// others shared. Not linked yet: one button to link.
export function CloudPicker({
  documentId,
  onDone,
}: {
  documentId?: string
  onDone: (result: { id: string; version: number }) => void
}) {
  const here = usePathname()
  const [linked, setLinked] = React.useState<boolean | null>(null)
  const [available, setAvailable] = React.useState(true)
  const [path, setPath] = React.useState<Place[]>([
    { id: null, name: "我的雲端" },
  ])
  const [entries, setEntries] = React.useState<Entry[] | null>(null)
  const [busy, setBusy] = React.useState<string | null>(null)
  const folder = path[path.length - 1].id

  React.useEffect(() => {
    // /cloud/callback sends the member back with ?cloud=<reason> when
    // linking failed.
    const failed = new URLSearchParams(window.location.search).get("cloud")
    if (failed) toast.error(failed)
    loadCloudStatus().then((result) => {
      setAvailable(result.data?.available ?? false)
      setLinked(result.data?.linked ?? false)
    })
  }, [])

  React.useEffect(() => {
    if (!linked) return
    let current = true
    loadCloudFiles({ folder }).then((result) => {
      if (!current) return
      if (result.error) {
        toast.error(result.error)
        if (/重新連結|還沒連結/.test(result.error)) setLinked(false)
        setEntries([])
      } else setEntries(result.data?.entries ?? [])
    })
    return () => {
      current = false
    }
  }, [linked, folder])

  if (linked === null)
    return <p className="py-12 text-center text-muted-foreground">載入中…</p>
  if (!available)
    return (
      <p className="py-12 text-center text-muted-foreground">
        雲端連結還沒設定
      </p>
    )
  if (!linked)
    return (
      <div className="flex justify-center py-12">
        {/* A plain link: /cloud/connect is a route that leaves the site. */}
        <Button
          render={
            <a href={`/cloud/connect?${new URLSearchParams({ next: here })}`} />
          }
        >
          連結雲端
        </Button>
      </div>
    )

  const go = (next: Place[]) => {
    setEntries(null)
    setPath(next)
  }
  const open = async (entry: Entry) => {
    if (entry.kind === "folder")
      return go([...path, { id: entry.id, name: entry.name }])
    setBusy(entry.id)
    const result = await importFromCloud({ id: entry.id, documentId })
    setBusy(null)
    if (!result.data) return toast.error(result.error ?? "打開失敗")
    onDone(result.data)
  }
  const atTop = folder === null

  return (
    <div className="flex flex-col gap-2">
      <nav
        aria-label="資料夾"
        className="flex flex-wrap items-center gap-1 text-muted-foreground"
      >
        {path.map((place, index) => (
          <React.Fragment key={index}>
            {index > 0 && <span aria-hidden>/</span>}
            <button
              type="button"
              className="min-h-10 rounded-control px-1 py-2 hover:text-foreground pointer-coarse:px-2"
              onClick={() => go(path.slice(0, index + 1))}
            >
              {place.name}
            </button>
          </React.Fragment>
        ))}
      </nav>
      <ul className="flex h-112 flex-col overflow-y-auto">
        {atTop && (
          <li>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() =>
                go([
                  { id: null, name: "我的雲端" },
                  { id: "shared", name: "與我共用" },
                ])
              }
              className="flex w-full items-center gap-3 rounded-control p-2 text-left hover:bg-muted disabled:opacity-50"
            >
              <UsersIcon className="shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">與我共用</span>
            </button>
          </li>
        )}
        {entries === null ? (
          <li className="py-12 text-center text-muted-foreground">載入中…</li>
        ) : entries.length === 0 && !atTop ? (
          <li className="py-12 text-center text-muted-foreground">
            這裡沒有能打開的檔案
          </li>
        ) : (
          entries.map((entry) => (
            <li key={entry.id}>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => open(entry)}
                className={cn(
                  "flex w-full items-center gap-3 rounded-control p-2 text-left hover:bg-muted disabled:opacity-50",
                  busy === entry.id && "bg-muted"
                )}
              >
                {entry.kind === "folder" ? (
                  <FolderIcon className="shrink-0 text-muted-foreground" />
                ) : (
                  <FileTextIcon className="shrink-0 text-muted-foreground" />
                )}
                <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                <span className="shrink-0 text-muted-foreground">
                  {busy === entry.id
                    ? "轉檔中…"
                    : entry.owner
                      ? entry.owner
                      : entry.kind === "folder"
                        ? formatWhen(entry.modified)
                        : megabytes(entry.size)}
                </span>
              </button>
            </li>
          ))
        )}
      </ul>
    </div>
  )
}
