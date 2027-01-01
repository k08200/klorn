/**
 * The product's icon vocabulary (Design System v3, §3.7): one lucide-react
 * glyph per concept, named by the concept, so the same idea draws the same
 * picture on every screen — and matches the Mac app's SF Symbol for it
 * (docs/design/redesign-2026-12/icon-map.md). Render through <Icon>:
 *
 *   <Icon icon={Icons.later} size={20} />
 *
 * Add a concept here (and to icon-map.md) rather than importing lucide-react
 * directly in a screen; inline <svg> icons migrate onto this set.
 */

import {
  Archive,
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  Bell,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  Clock,
  Ellipsis,
  ExternalLink,
  Files,
  Forward,
  Inbox,
  Keyboard,
  ListFilter,
  MailOpen,
  PanelLeft,
  PanelRight,
  Paperclip,
  Pencil,
  Plus,
  Reply,
  ReplyAll,
  Search,
  Send,
  Settings,
  Star,
  Tag,
  Trash,
  TriangleAlert,
  Undo2,
  X,
} from "lucide-react";
import { AssistantBubble, HomeSolid } from "./glyphs";

export const Icons = {
  // Navigation (sidebar, rail, tab bar)
  today: HomeSolid,
  mail: Inbox,
  calendar: Calendar,
  assistant: AssistantBubble,
  files: Files,
  approvals: BadgeCheck,
  notifications: Bell,
  settings: Settings,
  search: Search,
  sidebar: PanelLeft,
  assistantPanel: PanelRight,
  // Mail actions (same order as the row's context menu, §5)
  reply: Reply,
  replyAll: ReplyAll,
  forward: Forward,
  done: CircleCheck,
  later: Clock,
  markUnread: MailOpen,
  star: Star,
  label: Tag,
  archive: Archive,
  delete: Trash,
  send: Send,
  attach: Paperclip,
  compose: Pencil,
  filter: ListFilter,
  undo: Undo2,
  warning: TriangleAlert,
  // Generic controls
  add: Plus,
  close: X,
  check: Check,
  more: Ellipsis,
  expand: ChevronDown,
  disclosure: ChevronRight,
  back: ArrowLeft,
  forwardNav: ArrowRight,
  external: ExternalLink,
  shortcuts: Keyboard,
} as const;

export type IconName = keyof typeof Icons;
