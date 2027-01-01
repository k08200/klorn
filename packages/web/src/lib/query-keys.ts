/**
 * Centralized TanStack Query keys.
 *
 * Every cache key the EVE web client uses lives here so:
 *   1. invalidation can be triggered from anywhere without typos
 *      (e.g. after a mutation, call `queryClient.invalidateQueries({
 *      queryKey: queryKeys.tasks.list() })`).
 *   2. searching for "what reads this endpoint" is a single grep.
 *
 * Pattern: namespace → list / item / sub-resource. Always a tuple so
 * tanstack-query can match prefixes (`["tasks"]` invalidates every
 * `["tasks", ...]` key).
 */

export const queryKeys = {
  // GET /api/billing/status as the in-app Pro moments read it (trial length,
  // a Free user's daily AI allowance). The /billing page reads it on its own.
  billing: {
    all: ["billing"] as const,
    status: () => ["billing", "status"] as const,
  },
  // Files (productization plan P12): the drive's metadata list, per search.
  drive: {
    all: ["drive"] as const,
    files: (q: string, folder: string | null = null) => ["drive", "files", q, folder] as const,
    file: (id: string) => ["drive", "file", id] as const,
    // D3's web UI: one level of the Move picker, folders only.
    folders: (folder: string) => ["drive", "folders", folder] as const,
    recent: () => ["drive", "recent"] as const,
    // D3's web UI: the Klorn drive's file cap, quota and usage (dark: null).
    limits: () => ["drive", "limits"] as const,
    // D5c: the linked Google Drive accounts (dark: null).
    googleAccounts: () => ["drive", "google", "accounts"] as const,
  },
  // Smart actions (SMART_ACTIONS_ENABLED): one draft and one proposal per mail.
  smartActions: {
    all: ["smart-actions"] as const,
    offers: (emailId: string) => ["smart-actions", "offers", emailId] as const,
    replyDraft: (emailId: string) => ["smart-actions", "reply-draft", emailId] as const,
    eventProposal: (emailId: string) => ["smart-actions", "event-proposal", emailId] as const,
  },
  // Saved teams (team mode, P12).
  teams: {
    all: ["teams"] as const,
    list: () => ["teams", "list"] as const,
  },
  // The checklist (CHECKLIST_ENABLED).
  checklist: {
    all: ["checklist"] as const,
    list: () => ["checklist", "list"] as const,
  },
  tasks: {
    all: ["tasks"] as const,
    list: () => ["tasks", "list"] as const,
    detail: (id: string) => ["tasks", "detail", id] as const,
  },
  notes: {
    all: ["notes"] as const,
    list: (filters?: { search?: string; category?: string }) =>
      ["notes", "list", filters ?? {}] as const,
  },
  contacts: {
    all: ["contacts"] as const,
    list: () => ["contacts", "list"] as const,
    detail: (id: string) => ["contacts", "detail", id] as const,
  },
  briefing: {
    all: ["briefing"] as const,
    today: () => ["briefing", "today"] as const,
    feedback: (noteId: string) => ["briefing", "feedback", noteId] as const,
    status: () => ["briefing", "status"] as const,
    todayActions: () => ["briefing", "today-actions"] as const,
  },
  inbox: {
    all: ["inbox"] as const,
    summary: () => ["inbox", "summary"] as const,
    commitments: () => ["inbox", "commitments"] as const,
    pending: () => ["inbox", "pending"] as const,
    receipt: (date?: string) => ["inbox", "receipt", date ?? "today"] as const,
    linkedAccounts: () => ["inbox", "linked-accounts"] as const,
    outlookAccounts: () => ["inbox", "outlook-accounts"] as const,
  },
  screener: {
    all: ["screener"] as const,
    pending: () => ["screener", "pending"] as const,
  },
  pmf: {
    all: ["pmf"] as const,
    eligible: () => ["pmf", "eligible"] as const,
  },
  email: {
    all: ["email"] as const,
    list: (params?: {
      filter?: string;
      search?: string;
      category?: string;
      page?: number;
      inbox?: string;
    }) => ["email", "list", params ?? {}] as const,
    inboxes: () => ["email", "inboxes"] as const,
    unsent: () => ["email", "unsent"] as const,
    subscriptions: () => ["email", "subscriptions"] as const,
    detail: (id: string) => ["email", "detail", id] as const,
    forward: (id: string) => ["email", "forward", id] as const,
    candidates: (filters?: { status?: string; attention?: string }) =>
      ["email", "candidates", filters ?? {}] as const,
    rules: () => ["email", "rules"] as const,
  },
  commitments: {
    all: ["commitments"] as const,
    list: (status?: string) => ["commitments", "list", status ?? "all"] as const,
  },
  calendar: {
    all: ["calendar"] as const,
    events: (range?: { from: string; to: string }) => ["calendar", "events", range ?? {}] as const,
    linkedAccounts: () => ["calendar", "linked-accounts"] as const,
  },
  reminders: {
    all: ["reminders"] as const,
    list: () => ["reminders", "list"] as const,
  },
  settings: {
    all: ["settings"] as const,
    profile: () => ["settings", "profile"] as const,
    automation: () => ["settings", "automation"] as const,
    voice: () => ["settings", "voice"] as const,
    usage: (range?: string) => ["settings", "usage", range ?? "default"] as const,
    skills: () => ["settings", "skills"] as const,
    memory: () => ["settings", "memory"] as const,
    status: () => ["settings", "status"] as const,
  },
  chat: {
    all: ["chat"] as const,
    conversations: () => ["chat", "conversations"] as const,
    messages: (conversationId: string) => ["chat", "messages", conversationId] as const,
    // The emails a conversation proposed to send, for its approval cards.
    pendingActions: (conversationId: string) =>
      ["chat", "pending-actions", conversationId] as const,
  },
  notifications: {
    all: ["notifications"] as const,
    list: () => ["notifications", "list"] as const,
    count: () => ["notifications", "count"] as const,
  },
  playbooks: {
    all: ["playbooks"] as const,
    list: () => ["playbooks", "list"] as const,
    recommendations: (params?: { limit?: number; contextLimit?: number }) =>
      ["playbooks", "recommendations", params ?? {}] as const,
  },
  sms: {
    all: ["sms"] as const,
    phone: () => ["sms", "phone"] as const,
  },
} as const;
