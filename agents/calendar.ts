import ical from "node-ical";
import { escapeHtml } from "../telegram";
import { SectionResult } from "./types";

type CalendarEvent = {
  title: string;
  start: Date;
  end: Date | null;
  allDay: boolean;
  location: string | null;
};

function collectUrls(): string[] {
  return Object.keys(process.env)
    .filter((k) => k.startsWith("GOOGLE_CALENDAR_ICAL_URL"))
    .map((k) => process.env[k]!)
    .filter(Boolean);
}

function isAllDay(evt: any): boolean {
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

function formatTime(d: Date): string {
  const h = d.getHours().toString().padStart(2, "0");
  const m = d.getMinutes().toString().padStart(2, "0");
  return `${h}:${m}`;
}

export async function getCalendarBriefing(): Promise<SectionResult> {
  const urls = collectUrls();
  if (urls.length === 0) {
    return { html: "⚠️ Calendar unavailable: no iCal URLs configured", empty: true };
  }

  const today = new Date();
  const results = await Promise.allSettled(urls.map((url) => ical.async.fromURL(url)));

  const failed = results.filter((r) => r.status === "rejected");
  if (failed.length === urls.length) {
    console.error(
      "[calendar] all iCal fetches failed:",
      failed.map((f: any) => f.reason?.message),
    );
    return { html: "⚠️ Calendar unavailable", empty: true };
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
      start: e.start instanceof Date ? e.start : new Date(e.start),
      end: e.end ? (e.end instanceof Date ? e.end : new Date(e.end)) : null,
      allDay: isAllDay(e),
      location: e.location ?? null,
    }))
    .sort((a, b) => a.start.getTime() - b.start.getTime());

  if (events.length === 0) {
    return { html: "", empty: true };
  }

  const timed = events.filter((e) => !e.allDay);
  const allDay = events.filter((e) => e.allDay);

  const lines: string[] = [`📅 <b>Calendar — ${events.length} event${events.length === 1 ? "" : "s"}</b>`, ""];

  for (const evt of timed) {
    const loc = evt.location ? ` (${escapeHtml(evt.location)})` : "";
    lines.push(`${formatTime(evt.start)} — ${escapeHtml(evt.title)}${loc}`);
  }

  if (allDay.length > 0) {
    if (timed.length > 0) lines.push("");
    lines.push("✅ <b>To-dos</b>");
    for (const evt of allDay) {
      lines.push(`• ${escapeHtml(evt.title)}`);
    }
  }

  return { html: lines.join("\n"), empty: false };
}
