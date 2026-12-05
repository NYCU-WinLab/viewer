"use client"

import { BookOpenTextIcon, FileTextIcon } from "lucide-react"
import Link from "next/link"

import { buttonVariants } from "@/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

/** PDF or article, as two icons: the same place in both tool bars. */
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
          ["pdf", "PDF", FileTextIcon, href()],
          ["article", "文章", BookOpenTextIcon, href("article")],
        ] as const
      ).map(([view, label, Icon, to]) => (
        <Tooltip key={view}>
          <TooltipTrigger
            render={
              <Link
                href={to}
                aria-label={label}
                aria-current={current === view ? "page" : undefined}
                className={cn(
                  buttonVariants({
                    variant: current === view ? "default" : "ghost",
                    size: "icon",
                  }),
                  "rounded-full"
                )}
              />
            }
          >
            <Icon />
          </TooltipTrigger>
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
      ))}
      <span aria-hidden className="mx-1 h-6 w-px shrink-0 bg-border" />
    </>
  )
}
