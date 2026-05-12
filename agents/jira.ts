import axios from "axios";
import { escapeHtml } from "../telegram";
import { SectionResult } from "./types";
import { isOAuthConfigured, getAccessToken } from "./jira-auth";

type JiraInstance = {
  url: string;
  email: string;
  token: string;
  projects?: string[];
  assigneeOnly?: boolean;
};

type Issue = {
  key: string;
  project: string;
  summary: string;
  status: string;
  statusCategory: string;
  priority: string | null;
  updated: string;
  dueDate: string | null;
  domain: string;
};

const PER_PROJECT_LIMIT = 5;
const BLOCKED_PROJECTS = new Set(["GCMS"]);

function describeAxiosError(err: unknown): string {
  if (!axios.isAxiosError(err)) return (err as Error).message;

  const status = err.response?.status;
  const statusText = err.response?.statusText;
  const messages = err.response?.data?.errorMessages;
  const messageText = Array.isArray(messages) && messages.length > 0 ? `: ${messages.join("; ")}` : "";

  if (status) return `HTTP ${status}${statusText ? ` ${statusText}` : ""}${messageText}`;
  return err.message;
}

function parseInstances(): JiraInstance[] {
  const raw = process.env.JIRA_INSTANCES;
  if (!raw) return [];
  try {
    return JSON.parse(raw) as JiraInstance[];
  } catch (err) {
    console.error("[jira] failed to parse JIRA_INSTANCES:", (err as Error).message);
    return [];
  }
}

function normalizeUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}`;
  } catch {
    return url.replace(/\/+$/, "");
  }
}

async function fetchIssuesForInstance(instance: JiraInstance): Promise<Issue[]> {
  const baseUrl = normalizeUrl(instance.url);

  let authValue: string;
  if (isOAuthConfigured()) {
    authValue = `Bearer ${await getAccessToken()}`;
  } else {
    if (!instance.email || !instance.token) {
      throw new Error("No OAuth configured and no email/token in instance config");
    }
    authValue = "Basic " + Buffer.from(`${instance.email}:${instance.token}`).toString("base64");
  }
  const headers = { Authorization: authValue, Accept: "application/json" };

  // Jira search endpoints can return 200 anonymously. Verify credentials first so
  // invalid tokens do not masquerade as "no open tickets".
  await axios.get(`${baseUrl}/rest/api/3/myself`, {
    headers,
    timeout: 15000,
  });

  const allowed = (instance.projects ?? []).filter((k) => !BLOCKED_PROJECTS.has(k));
  if ((instance.projects ?? []).length > 0 && allowed.length === 0) {
    // Every project on this instance is blocked — nothing to do.
    return [];
  }
  const projectClause =
    allowed.length > 0 ? ` AND project in (${allowed.map((k) => `"${k}"`).join(",")})` : "";

  const assigneeOnly = instance.assigneeOnly !== false; // default true
  const assigneeClause = assigneeOnly ? "assignee = currentUser() AND " : "";

  const jql = `${assigneeClause}statusCategory != Done${projectClause} ORDER BY status ASC, updated DESC`;

  const res = await axios.get(`${baseUrl}/rest/api/3/search/jql`, {
    headers,
    params: {
      jql,
      maxResults: 100,
      fields: "summary,status,priority,updated,duedate,project",
    },
    timeout: 15000,
  });

  const raw = (res.data?.issues ?? []) as any[];

  return raw.map((issue) => {
    const key: string = issue.key ?? "";
    const projectKey: string = issue.fields?.project?.key ?? key.split("-")[0] ?? "UNKNOWN";
    return {
      key,
      project: projectKey,
      summary: issue.fields?.summary ?? "",
      status: issue.fields?.status?.name ?? "Unknown",
      statusCategory: issue.fields?.status?.statusCategory?.key ?? "new",
      priority: issue.fields?.priority?.name ?? null,
      updated: issue.fields?.updated ?? "",
      dueDate: issue.fields?.duedate ?? null,
      domain: baseUrl,
    };
  });
}

function isOnHold(issue: Issue): boolean {
  return /on\s*hold/i.test(issue.status);
}

function isInProgress(issue: Issue): boolean {
  return issue.statusCategory === "indeterminate" && !isOnHold(issue);
}

function isToDo(issue: Issue): boolean {
  return issue.statusCategory === "new" && !isOnHold(issue);
}

function rankStatus(issue: Issue): number {
  if (isInProgress(issue)) return 0;
  if (isToDo(issue)) return 1;
  if (isOnHold(issue)) return 2;
  return 3;
}

export async function getJiraBriefing(): Promise<SectionResult> {
  const instances = parseInstances();
  if (instances.length === 0) {
    return { html: "⚠️ Jira unavailable: no instances configured", empty: true };
  }

  const results = await Promise.allSettled(instances.map(fetchIssuesForInstance));

  const failed: { domain: string; reason: string }[] = [];
  const all: Issue[] = results
    .flatMap((r, i) => {
      if (r.status === "rejected") {
        const domain = normalizeUrl(instances[i].url);
        const reason = describeAxiosError(r.reason);
        failed.push({ domain, reason });
        console.error(`[jira] ${domain} failed:`, reason);
        return [];
      }
      return r.value;
    })
    .filter((issue) => !BLOCKED_PROJECTS.has(issue.project));

  if (all.length === 0 && failed.length === instances.length) {
    const details = failed
      .map((f) => `• ${new URL(f.domain).host} — ${f.reason}`)
      .join("\n");
    console.warn(`[jira] all domains failed, skipping section:\n${details}`);
    return { html: "", empty: true };
  }

  const totals = {
    open: all.length,
    inProgress: all.filter(isInProgress).length,
    toDo: all.filter(isToDo).length,
    onHold: all.filter(isOnHold).length,
  };

  const inProgressList = all.filter(isInProgress);
  const topItem = inProgressList[0]?.key ?? all.filter(isToDo)[0]?.key;

  if (totals.open === 0) {
    return {
      html: "🎯 <b>Jira — Today's Focus</b>\n\nNo open tickets. 🎉",
      empty: true,
    };
  }

  const byProject = new Map<string, Issue[]>();
  for (const issue of all) {
    const bucket = byProject.get(issue.project) ?? [];
    bucket.push(issue);
    byProject.set(issue.project, bucket);
  }

  const projectsSorted = [...byProject.keys()].sort((a, b) => {
    const diff = byProject.get(b)!.length - byProject.get(a)!.length;
    if (diff !== 0) return diff;
    return a.localeCompare(b);
  });

  const lines: string[] = ["🎯 <b>Jira — Today's Focus</b>", ""];

  for (const projectKey of projectsSorted) {
    const bucket = byProject.get(projectKey)!;
    const projectOpen = all.filter((i) => i.project === projectKey).length;
    bucket.sort((a, b) => rankStatus(a) - rankStatus(b));

    lines.push(`<b>${escapeHtml(projectKey)}</b> — ${projectOpen} open`);

    const shown = bucket.slice(0, PER_PROJECT_LIMIT);
    for (const issue of shown) {
      let icon = "⚪";
      let statusSuffix = "";
      if (isInProgress(issue)) {
        icon = "🔵";
        statusSuffix = ` — <i>${escapeHtml(issue.status)}</i>`;
      } else if (isOnHold(issue)) {
        icon = "⏸️";
        statusSuffix = ` — <i>On Hold</i>`;
      }
      const summary = escapeHtml(issue.summary);
      const key = escapeHtml(issue.key);
      lines.push(`${icon} ${key}: ${summary}${statusSuffix}`);
    }

    const remaining = bucket.length - shown.length;
    if (remaining > 0) lines.push(`   ... +${remaining} more`);
    lines.push("");
  }

  lines.push(
    `📊 Total: ${totals.open} open · ${totals.inProgress} in progress · ${totals.toDo} to do · ${totals.onHold} on hold`,
  );

  if (failed.length > 0) {
    lines.push("");
    lines.push(
      `⚠️ Some domains were unreachable: ${failed.map((f) => escapeHtml(new URL(f.domain).host)).join(", ")}`,
    );
  }

  return { html: lines.join("\n"), empty: false, topItem };
}
