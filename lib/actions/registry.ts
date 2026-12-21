import {
  addAnnotation,
  addComment,
  deleteAnnotation,
  deleteComment,
  editComment,
  listAnnotations,
  resolveAnnotation,
} from "@/lib/actions/annotations"
import { getArticle, importArxiv, readArticle } from "@/lib/actions/articles"
import { askClaude, explainText, summarizeNotes } from "@/lib/actions/claude"
import type { Action } from "@/lib/actions/define"
import {
  deleteDocument,
  getDocument,
  getDocumentPdf,
  listDocuments,
  listShares,
  listDocumentPeople,
  renameDocument,
  shareDocument,
  unshareDocument,
  uploadDocument,
} from "@/lib/actions/documents"
import { getWorkbook, readSheet } from "@/lib/actions/sheets"
import {
  createGuestLink,
  guestLinkInfo,
  joinAsGuest,
  listGuestLinks,
  revokeGuestLink,
} from "@/lib/actions/guests"
import {
  cloudStatus,
  importCloudFile,
  linkCloud,
  listCloudFiles,
  unlinkCloud,
} from "@/lib/actions/cloud"
import { getMemberAvatar, listMembers } from "@/lib/actions/members"
import {
  checkNextcloudVersion,
  importNextcloudFile,
  linkNextcloud,
  listNextcloudFiles,
  nextcloudStatus,
  syncNextcloudVersion,
  unlinkNextcloud,
} from "@/lib/actions/nextcloud"
import {
  downloadNextcloudFile,
  extractNextcloudText,
  readNextcloudText,
  searchNextcloudFiles,
  setNextcloudAgentAccess,
  statNextcloudFile,
  takeNextcloudDownload,
} from "@/lib/actions/nextcloud-files"
import { translateText } from "@/lib/actions/translate"
import { whoami } from "@/lib/actions/users"

/** Every action, in the order MCP lists them. */
export const actions: Action[] = [
  whoami,
  listDocuments,
  getDocument,
  getDocumentPdf,
  uploadDocument,
  importArxiv,
  renameDocument,
  deleteDocument,
  listShares,
  listDocumentPeople,
  shareDocument,
  unshareDocument,
  getArticle,
  readArticle,
  getWorkbook,
  readSheet,
  listAnnotations,
  addAnnotation,
  deleteAnnotation,
  resolveAnnotation,
  addComment,
  editComment,
  deleteComment,
  translateText,
  explainText,
  askClaude,
  summarizeNotes,
  listMembers,
  getMemberAvatar,
  createGuestLink,
  listGuestLinks,
  revokeGuestLink,
  guestLinkInfo,
  joinAsGuest,
  nextcloudStatus,
  linkNextcloud,
  unlinkNextcloud,
  listNextcloudFiles,
  importNextcloudFile,
  checkNextcloudVersion,
  syncNextcloudVersion,
  statNextcloudFile,
  readNextcloudText,
  extractNextcloudText,
  downloadNextcloudFile,
  searchNextcloudFiles,
  setNextcloudAgentAccess,
  takeNextcloudDownload,
  cloudStatus,
  linkCloud,
  unlinkCloud,
  listCloudFiles,
  importCloudFile,
]
