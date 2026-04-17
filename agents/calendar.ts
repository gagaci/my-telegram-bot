import ical from "node-ical";
import { askGPTWithRetry } from "../llm";

type CalendarEvent = {
  title: string;
  start: string;
  end: string | null;
  allDay: boolean;
  location: string | null;
  description: string | null;
};

function collectUrls(): string[] {
  return Object.keys(process.env)
    .filter((k) => k.startsWith("GOOGLE_CALENDAR_ICAL_URL"))
    .map((k) => process.env[k]!)
    .filter(Boolean);
}

function isAllDay(evt: any): boolean {
  // node-ical sets datetype on start/end for DATE-only values
  if (evt.datetype === "date") return true;
  const start = evt.start instanceof Date ? evt.start : new Date(evt.start);
  const end = evt.end instanceof Date ? evt.end : evt.end ? new Date(evt.end) : null;
  if (!end) return false;
  return (
    start.getHours() === 0 &&
    start.getMinutes() === 0 &&
    end.getHours() === 0 &&
    end.getMinutes() === 0
  );
}

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export async function getCalendarBriefing(): Promise<string> {
  const urls = collectUrls();
  if (urls.length === 0) {
    return "⚠️ Calendar unavailable: no iCal URLs configured";
  }

  const today = new Date();

  const results = await Promise.allSettled(urls.map((url) => ical.async.fromURL(url)));

  const failed = results.filter((r) => r.status === "rejected");
  if (failed.length === urls.length) {
    console.error("[calendar] all iCal fetches failed:", failed.map((f: any) => f.reason?.message));
    return "⚠️ Calendar unavailable";
  }

  const events: CalendarEvent[] = results
    .flatMap((r) => (r.status === "fulfilled" ? Object.values(r.value) : []))
    .filter((e: any) => e.type === "VEVENT")
    .filter((e: any) => {
      const start = e.start instanceof Date ? e.start : new Date(e.start);
      return sameDay(start, today);
    })
    .map((e: any) => ({
      title: e.summary ?? "(no title)",
      start: (e.start instanceof Date ? e.start : new Date(e.start)).toISOString(),
      end: e.end ? (e.end instanceof Date ? e.end : new Date(e.end)).toISOString() : null,
      allDay: isAllDay(e),
      location: e.location ?? null,
      description: e.description ?? null,
    }));

  if (events.length === 0) {
    return "📅 *Calendar*\nNo events scheduled today. Clear runway. 🛫";
  }

  const prompt = `
Here are my calendar events for today (${today.toDateString()}):
${JSON.stringify(events, null, 2)}

Write a concise Telegram message (Markdown + emojis) that:
1. Starts with a header like "📅 *Today — N events*".
2. Lists meetings with their start times (local).
3. Treats all-day events as to-dos under a "✅ *To-dos*" subheader.
4. Flags anything that needs prep (meetings with agendas, docs to review, external attendees hinted in the description).
5. Calls out time conflicts if any exist.

Keep it short and scannable. No filler.
`.trim();

  return askGPTWithRetry(prompt);
}
