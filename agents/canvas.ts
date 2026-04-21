import axios from "axios";
import { askGPT } from "../llm";
import { escapeHtml } from "../telegram";
import { SectionResult } from "./types";

type Course = { id: number; name: string };

type RawAssignment = {
  id: number;
  name: string;
  due_at: string | null;
  description: string | null;
  points_possible: number | null;
  has_submitted_submissions?: boolean;
  submission?: { workflow_state?: string } | null;
};

type Assignment = {
  courseName: string;
  title: string;
  dueAt: Date | null;
  descriptionPlain: string;
  pointsPossible: number | null;
  submissionStatus: string;
};

function stripHtml(html: string | null): string {
  if (!html) return "";
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
}

function submissionStatusOf(a: RawAssignment): string {
  if (a.submission?.workflow_state) return a.submission.workflow_state;
  if (a.has_submitted_submissions) return "submitted";
  return "unsubmitted";
}

function prettyStatus(raw: string): string {
  const map: Record<string, string> = {
    unsubmitted: "Unsubmitted",
    submitted: "Submitted",
    graded: "Graded",
    pending_review: "Pending review",
  };
  return map[raw] ?? raw;
}

async function fetchCourses(baseUrl: string, authHeader: string): Promise<Course[]> {
  const res = await axios.get(`${baseUrl}/api/v1/courses`, {
    headers: { Authorization: authHeader, Accept: "application/json" },
    params: { enrollment_state: "active", per_page: 100 },
    timeout: 15000,
  });
  return (res.data ?? [])
    .filter((c: any) => c && c.id && c.name)
    .map((c: any) => ({ id: c.id, name: c.name }));
}

async function fetchAssignmentsForCourse(
  baseUrl: string,
  authHeader: string,
  course: Course,
): Promise<Assignment[]> {
  const res = await axios.get(`${baseUrl}/api/v1/courses/${course.id}/assignments`, {
    headers: { Authorization: authHeader, Accept: "application/json" },
    params: {
      bucket: "upcoming",
      order_by: "due_at",
      per_page: 10,
      include: ["submission"],
    },
    timeout: 15000,
  });

  return (res.data ?? []).map((a: RawAssignment) => ({
    courseName: course.name,
    title: a.name,
    dueAt: a.due_at ? new Date(a.due_at) : null,
    descriptionPlain: stripHtml(a.description),
    pointsPossible: a.points_possible,
    submissionStatus: submissionStatusOf(a),
  }));
}

function formatDeadline(due: Date | null): string {
  if (!due) return "No deadline set";

  const now = Date.now();
  const diffMs = due.getTime() - now;
  const diffHours = diffMs / (1000 * 60 * 60);
  const diffDays = Math.floor(diffHours / 24);

  const datePart = due.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  const timePart = due.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });

  let countdown: string;
  if (diffMs < 0) countdown = "Overdue";
  else if (diffHours < 1) countdown = "Due in <1 hour";
  else if (diffHours < 24) countdown = `Due in ${Math.round(diffHours)} hours`;
  else if (diffDays === 1) countdown = "Due tomorrow";
  else countdown = `Due in ${diffDays} days`;

  return `${countdown} — ${datePart}, ${timePart}`;
}

async function summarizeDescription(a: Assignment): Promise<string> {
  if (!a.descriptionPlain) return "";
  try {
    const out = await askGPT(
      `One short sentence describing what this assignment requires. No preamble.
Title: ${a.title}
Course: ${a.courseName}
Description: ${a.descriptionPlain}`,
    );
    return out.replace(/\s+/g, " ").trim();
  } catch (err) {
    console.warn("[canvas] summary failed for", a.title, (err as Error).message);
    return "";
  }
}

export async function getCanvasBriefing(): Promise<SectionResult> {
  try {
    const token = process.env.CANVAS_API_TOKEN;
    const baseUrlRaw = process.env.CANVAS_BASE_URL;

    if (!token || !baseUrlRaw) {
      return {
        html: "⚠️ Canvas unavailable: missing CANVAS_API_TOKEN or CANVAS_BASE_URL",
        empty: true,
      };
    }

    const baseUrl = baseUrlRaw.replace(/\/+$/, "");
    const authHeader = `Bearer ${token}`;

    const courses = await fetchCourses(baseUrl, authHeader);
    if (courses.length === 0) {
      return { html: "🎓 <b>Assignments</b>\nNo active courses.", empty: true };
    }

    const results = await Promise.allSettled(
      courses.map((c) => fetchAssignmentsForCourse(baseUrl, authHeader, c)),
    );

    const failed: string[] = [];
    const assignments: Assignment[] = results.flatMap((r, i) => {
      if (r.status === "rejected") {
        failed.push(courses[i].name);
        console.error(`[canvas] ${courses[i].name} failed:`, (r.reason as Error).message);
        return [];
      }
      return r.value;
    });

    if (assignments.length === 0) {
      return { html: "", empty: true };
    }

    const sorted = [...assignments].sort((a, b) => {
      if (a.dueAt === null && b.dueAt === null) return 0;
      if (a.dueAt === null) return 1;
      if (b.dueAt === null) return -1;
      return a.dueAt.getTime() - b.dueAt.getTime();
    });

    const summaries = await Promise.all(sorted.map(summarizeDescription));

    const lines: string[] = [
      `🎓 <b>Assignments — ${sorted.length} upcoming</b>`,
      "",
    ];

    const now = Date.now();
    sorted.forEach((a, i) => {
      const course = escapeHtml(a.courseName);
      const title = escapeHtml(a.title);
      const pts = a.pointsPossible != null ? ` · ${a.pointsPossible} pts` : "";
      const statusSuffix =
        a.submissionStatus !== "submitted" && a.submissionStatus !== "graded"
          ? ` · <i>${escapeHtml(prettyStatus(a.submissionStatus))}</i>`
          : "";
      const urgent =
        a.dueAt && a.dueAt.getTime() - now < 24 * 60 * 60 * 1000 && a.dueAt.getTime() >= now
          ? "🚨 <b>URGENT</b> "
          : "";

      lines.push(`📘 <b>${course}</b>`);
      lines.push(`${title}${pts}${statusSuffix}`);
      lines.push(`${urgent}⏰ ${escapeHtml(formatDeadline(a.dueAt))}`);
      if (summaries[i]) lines.push("");
      if (summaries[i]) lines.push(escapeHtml(summaries[i]));
      if (i < sorted.length - 1) {
        lines.push("");
        lines.push("─");
        lines.push("");
      }
    });

    if (failed.length > 0) {
      lines.push("");
      lines.push(`⚠️ Could not load: ${failed.map((f) => escapeHtml(f)).join(", ")}`);
    }

    const topItem = sorted[0]?.title;
    return { html: lines.join("\n"), empty: false, topItem };
  } catch (err) {
    console.error("[canvas] fatal:", (err as Error).message);
    return { html: "⚠️ Canvas unavailable", empty: true };
  }
}
