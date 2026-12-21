"use server"

import type { z } from "zod"

import {
  addAnnotation,
  addComment,
  deleteAnnotation,
  deleteComment,
  editComment,
  resolveAnnotation,
} from "@/lib/actions/annotations"
import { importArxiv, readArticle } from "@/lib/actions/articles"
import { askClaude, explainText, summarizeNotes } from "@/lib/actions/claude"
import { type Action, errorMessage, runAction } from "@/lib/actions/define"
import {
  deleteDocument,
  listShares,
  renameDocument,
  shareDocument,
  unshareDocument,
} from "@/lib/actions/documents"
import {
  createGuestLink,
  listGuestLinks,
  revokeGuestLink,
} from "@/lib/actions/guests"
import { listMembers } from "@/lib/actions/members"
import {
  checkNextcloudVersion,
  importNextcloudFile,
  listNextcloudFiles,
  nextcloudStatus,
  syncNextcloudVersion,
  unlinkNextcloud,
} from "@/lib/actions/nextcloud"
import { setNextcloudAgentAccess } from "@/lib/actions/nextcloud-files"
import {
  cloudStatus,
  importCloudFile,
  listCloudFiles,
  unlinkCloud,
} from "@/lib/actions/cloud"
import { translateText } from "@/lib/actions/translate"
import { requireActor } from "@/lib/auth/session"

// Every page's writes, one wrapper each. A failure comes back as { error }
// for a toast; success returns the action's result. Open pages refresh
// through LiveRefresh, so nothing here revalidates.
async function call<Input extends z.ZodObject, Output>(
  action: Action<Input, Output>,
  input: unknown
): Promise<
  { data: Output; error?: undefined } | { error: string; data?: undefined }
> {
  const actor = await requireActor()
  try {
    return { data: await runAction(action, actor, input) }
  } catch (error) {
    return { error: errorMessage(error) }
  }
}

export const rename = async (input: unknown) => call(renameDocument, input)
export const remove = async (input: unknown) => call(deleteDocument, input)
export const loadShares = async (input: unknown) => call(listShares, input)
export const share = async (input: unknown) => call(shareDocument, input)
export const unshare = async (input: unknown) => call(unshareDocument, input)
export const loadMembers = async () => call(listMembers, {})
export const inviteGuest = async (input: unknown) =>
  call(createGuestLink, input)
export const loadGuestLinks = async (input: unknown) =>
  call(listGuestLinks, input)
export const uninviteGuest = async (input: unknown) =>
  call(revokeGuestLink, input)

export const mark = async (input: unknown) => call(addAnnotation, input)
export const unmark = async (input: unknown) => call(deleteAnnotation, input)
export const resolve = async (input: unknown) => call(resolveAnnotation, input)
export const comment = async (input: unknown) => call(addComment, input)
export const reword = async (input: unknown) => call(editComment, input)
export const uncomment = async (input: unknown) => call(deleteComment, input)
export const translate = async (input: unknown) => call(translateText, input)
export const explain = async (input: unknown) => call(explainText, input)
export const askClaudeInNote = async (input: unknown) => call(askClaude, input)
export const summarizeNotesOf = async (input: unknown) =>
  call(summarizeNotes, input)

export const loadNextcloudStatus = async () => call(nextcloudStatus, {})
export const loadNextcloudFiles = async (input: unknown) =>
  call(listNextcloudFiles, input)
export const importFromNextcloud = async (input: unknown) =>
  call(importNextcloudFile, input)
export const unlinkFromNextcloud = async () => call(unlinkNextcloud, {})
export const loadCloudStatus = async () => call(cloudStatus, {})
export const loadCloudFiles = async (input: unknown) =>
  call(listCloudFiles, input)
export const importFromCloud = async (input: unknown) =>
  call(importCloudFile, input)
export const unlinkFromCloud = async () => call(unlinkCloud, {})
export const setAgentAccess = async (input: unknown) =>
  call(setNextcloudAgentAccess, input)
export const checkNextcloud = async (input: unknown) =>
  call(checkNextcloudVersion, input)
export const syncNextcloud = async (input: unknown) =>
  call(syncNextcloudVersion, input)
export const fromArxiv = async (input: unknown) => call(importArxiv, input)
export const readAsArticle = async (input: unknown) => call(readArticle, input)
