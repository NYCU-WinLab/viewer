"use client"

import Link from "next/link"

import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"

/** PDF or article: the same place in both tool bars. */
export function ViewSwitch({
  documentId,
  version,
  current,
}: {
  documentId: string
  version: number
  current: "pdf" | "article"
}) {
  const href = (view?: string) => {
    const params = new URLSearchParams({ v: String(version) })
    if (view) params.set("view", view)
    return `/d/${documentId}?${params}`
  }
  return (
    <>
      {(
        [
          ["pdf", "PDF", href()],
          ["article", "文章", href("article")],
        ] as const
      ).map(([view, label, to]) => (
        <Link
          key={view}
          href={to}
          aria-current={current === view ? "page" : undefined}
          className={cn(
            buttonVariants({ variant: current === view ? "default" : "ghost" }),
            "rounded-full max-sm:px-2"
          )}
        >
          {label}
        </Link>
      ))}
      <span aria-hidden className="mx-1 h-6 w-px shrink-0 bg-border" />
    </>
  )
}
