/**
 * Meeting Auto-Attendance & Summarization
 *
 * - Monitors Google Calendar for upcoming meetings
 * - Auto-opens meeting links (Google Meet, Zoom)
 * - Records audio via macOS (if permissions granted)
 * - Summarizes meeting content
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { calendar_v3 } from "googleapis";
import { getUserLlmCredentials } from "../llm/llm-credentials.js";
import { parseLlmJson } from "../llm/llm-json.js";
import { createCompletion, MODEL } from "../llm/openai.js";
import { getAuthedClient } from "../mail/gmail.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { googleAttendeeCount, googleMeetingLinkOf } from "./calendar-providers/google.js";
import { meetingLinkInText } from "./meeting-link.js";
import { storedStartRingMeetings, UNTITLED_MEETING } from "./meeting-stored-fallback.js";

const exec = promisify(execFile);
const IS_MACOS = process.platform === "darwin";

interface MeetingEvent {
  id: string;
  summary: string;
  start: string;
  end: string;
  meetingLink: string | null;
  attendees: string[];
  /** CalendarEvent.attendeeCount's rule (google.ts googleAttendeeCount): a count, never who. */
  attendeeCount: number | null;
}

interface MeetingSummary {
  title: string;
  date: string;
  duration: string;
  attendees: string[];
  keyPoints: string[];
  actionItems: string[];
  decisions: string[];
  rawNotes: string;
}

// A Zoom or Meet link written into the description or location. Each runs to the
// next whitespace, so trailing punctuation stays part of the link (unchanged).
// The Zoom host must be zoom.us or a subdomain of it: an invite's text is
// attacker-controlled, and an unanchored match turned any https page that merely
// mentions "zoom.us/" into the meeting link a notification opens.

/**
 * The join link of a Google event: conferenceData / hangoutLink first, else a
 * Zoom or Meet link in the description or location. Every candidate passes the
 * https-only gate, so an unsafe one is skipped for the next.
 */
function meetingLinkOf(event: calendar_v3.Schema$Event): string | null {
  return googleMeetingLinkOf(event) ?? meetingLinkInText(event.description, event.location);
}

export interface UpcomingMeetingsOptions {
  /**
   * When the live listing fails, answer from the stored primary-calendar rows
   * that start inside the start ring's window (meeting-stored-fallback.ts).
   * Only the start ring (background.ts) asks: a missing grant is not a failure
   * (the T-60 heads-up covers it), and the agent's tool keeps its answer.
   */
  storedOnFailure?: boolean;
}

/** Check calendar for upcoming meetings with video links */
export async function getUpcomingMeetings(
  userId: string,
  options: UpcomingMeetingsOptions = {},
): Promise<MeetingEvent[]> {
  // Use the shared authed client (getAuthedClient) rather than a raw OAuth2
  // client built from the stored token. A bare `new google.auth.OAuth2()` has
  // no client credentials, so it cannot refresh an expired access token and
  // never persists a refreshed one — once the access token expired, the call
  // would fail and the bare catch below would silently return [], so meeting
  // reminders would just stop with no signal. getAuthedClient refreshes and
  // persists the token the same way the Gmail path does.
  const auth = await getAuthedClient(userId);
  if (!auth) return [];

  try {
    const { google } = await import("googleapis");
    const calendar = google.calendar({ version: "v3", auth });
    const now = new Date();
    const later = new Date(now.getTime() + 24 * 60 * 60 * 1000); // next 24 hours

    const response = await calendar.events.list({
      calendarId: "primary",
      timeMin: now.toISOString(),
      timeMax: later.toISOString(),
      singleEvents: true,
      orderBy: "startTime",
    });

    return (response.data.items || [])
      .map((event) => ({
        id: event.id || "",
        summary: event.summary || UNTITLED_MEETING,
        start: event.start?.dateTime || event.start?.date || "",
        end: event.end?.dateTime || event.end?.date || "",
        meetingLink: meetingLinkOf(event),
        attendees: (event.attendees || []).map((a) => a.email || "").filter(Boolean),
        attendeeCount: googleAttendeeCount(event),
      }))
      .filter((e) => e.meetingLink); // Only meetings with links
  } catch (err) {
    // Never swallow silently: without a signal, a systemic calendar failure
    // (revoked scope, API outage) is indistinguishable from "no meetings".
    // Facts only, on a fresh Error: a GaxiosError carries the outbound request
    // config (incl. the Authorization: Bearer header) on err.config, and its
    // message can quote the events it was asked about.
    logDbFailure("[MEETING] getUpcomingMeetings failed", err, { ids: { userId } });
    captureDbFailure("[MEETING] getUpcomingMeetings failed", err, {
      tags: { scope: "meeting.get-upcoming" },
    });
    return options.storedOnFailure ? storedMeetingsOrNone(userId) : [];
  }
}

/** The start ring's stored fallback; a failing read is reported as facts and rings nothing. */
async function storedMeetingsOrNone(userId: string): Promise<MeetingEvent[]> {
  try {
    const stored = await storedStartRingMeetings(userId, new Date());
    if (stored.length > 0) {
      console.warn(
        `[MEETING] live calendar read failed; ${stored.length} stored meeting(s) used for user ${userId}`,
      );
    }
    return stored;
  } catch (err) {
    logDbFailure("[MEETING] stored meeting fallback failed", err, { ids: { userId } });
    return [];
  }
}

/** Allowed meeting platform hostnames */
const ALLOWED_MEETING_HOSTS = [
  "meet.google.com",
  "zoom.us",
  "us02web.zoom.us",
  "us04web.zoom.us",
  "us05web.zoom.us",
  "us06web.zoom.us",
  "teams.microsoft.com",
  "teams.live.com",
  "whereby.com",
  "around.co",
  "gather.town",
  "app.gather.town",
];

/** Auto-open a meeting link in the default browser */
export async function joinMeeting(
  meetingLink: string,
): Promise<{ success: boolean; link: string; error?: string }> {
  if (!IS_MACOS) throw new Error("Auto-join requires macOS");

  // Validate URL to prevent SSRF / command injection
  let parsed: URL;
  try {
    parsed = new URL(meetingLink);
  } catch {
    return { success: false, link: meetingLink, error: "Invalid URL" };
  }

  if (parsed.protocol !== "https:") {
    return {
      success: false,
      link: meetingLink,
      error: "Only HTTPS meeting links are allowed",
    };
  }

  const host = parsed.hostname.toLowerCase();
  const isAllowed = ALLOWED_MEETING_HOSTS.some(
    (allowed) => host === allowed || host.endsWith(`.${allowed}`),
  );
  if (!isAllowed) {
    return {
      success: false,
      link: meetingLink,
      error: `Unrecognized meeting platform: ${host}`,
    };
  }

  await exec("open", [parsed.href], { timeout: 5_000 });
  return { success: true, link: parsed.href };
}

/** Start audio recording via macOS (requires permission) */
export async function startRecording(): Promise<{ path: string; pid: number }> {
  if (!IS_MACOS) throw new Error("Recording requires macOS");

  const path = `/tmp/klorn-meeting-${Date.now()}.m4a`;

  // Use macOS built-in afrecord or sox
  const proc = require("node:child_process").spawn("afrecord", ["-d", "aac", "-f", "m4af", path], {
    detached: true,
    stdio: "ignore",
  });
  proc.unref();

  return { path, pid: proc.pid || 0 };
}

/** Stop audio recording */
export async function stopRecording(pid: number): Promise<{ success: boolean }> {
  try {
    process.kill(pid, "SIGTERM");
    return { success: true };
  } catch {
    return { success: false };
  }
}

/** Summarize meeting notes using LLM */
export async function summarizeMeeting(
  userId: string,
  title: string,
  notes: string,
  attendees: string[],
): Promise<MeetingSummary> {
  const response = await createCompletion(
    {
      model: MODEL,
      messages: [
        {
          role: "system",
          content: `You are a meeting notes summarizer. Given raw meeting notes, create a structured summary in JSON format with these fields:
- keyPoints: array of key discussion points (max 10)
- actionItems: array of action items with assignees if mentioned
- decisions: array of decisions made
Keep it concise and actionable. Respond in the same language as the notes.`,
        },
        {
          role: "user",
          content: `Meeting: ${title}\nAttendees: ${attendees.join(", ")}\n\nNotes:\n${notes}`,
        },
      ],
    },
    { userId, credentials: await getUserLlmCredentials(userId), work: "summaries" },
  );

  const content = response.choices[0]?.message?.content || "{}";
  let parsed: {
    keyPoints?: string[];
    actionItems?: string[];
    decisions?: string[];
  };
  try {
    parsed = parseLlmJson<typeof parsed>(content);
  } catch {
    parsed = { keyPoints: [content], actionItems: [], decisions: [] };
  }

  return {
    title,
    date: new Date().toISOString(),
    duration: "unknown",
    attendees,
    keyPoints: parsed.keyPoints || [],
    actionItems: parsed.actionItems || [],
    decisions: parsed.decisions || [],
    rawNotes: notes,
  };
}

// Tool definitions for function calling
export const MEETING_TOOLS = [
  {
    type: "function" as const,
    function: {
      name: "get_upcoming_meetings",
      description:
        "Get upcoming meetings with video call links from Google Calendar (next 24 hours). Shows meeting title, time, link, and attendees.",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "join_meeting",
      description:
        "Auto-open a meeting link (Google Meet, Zoom) in the browser. Use when user says 'join my meeting' or when it's time for a scheduled meeting.",
      parameters: {
        type: "object",
        properties: {
          meeting_link: {
            type: "string",
            description: "The meeting URL (Google Meet or Zoom link)",
          },
        },
        required: ["meeting_link"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "summarize_meeting",
      description:
        "Summarize meeting notes into key points, action items, and decisions. Use after a meeting when the user provides notes or wants a summary.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Meeting title" },
          notes: {
            type: "string",
            description: "Raw meeting notes or transcript",
          },
          attendees: {
            type: "array",
            items: { type: "string" },
            description: "List of attendee names/emails",
          },
        },
        required: ["title", "notes"],
      },
    },
  },
];
