import axios from "axios";
import { askGPTWithRetry } from "../llm";

type JiraInstance = {
  url: string;
  email: string;
  token: string;
  projects: string[];
};

type TaggedIssue = {
  key: string;
  summary: string;
  status: string;
  priority: string | null;
  issueType: string;
  updated: string;
  dueDate: string | null;
  domain: string;
};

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
  // Strip any path like /jira/software/projects/XYZ — keep only origin
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}`;
  } catch {
    return url.replace(/\/+$/, "");
  }
}

async function fetchIssuesForInstance(instance: JiraInstance): Promise<TaggedIssue[]> {
  const baseUrl = normalizeUrl(instance.url);
  const authHeader =
    "Basic " + Buffer.from(`${instance.email}:${instance.token}`).toString("base64");

  const jql = `assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC`;

  // Atlassian retired /rest/api/3/search — use the new /search/jql endpoint.
  const res = await axios.get(`${baseUrl}/rest/api/3/search/jql`, {
    headers: {
      Authorization: authHeader,
      Accept: "application/json",
    },
    params: {
      jql,
      maxResults: 20,
      fields: "summary,status,priority,issuetype,updated,duedate",
    },
    timeout: 15000,
  });

  const issues = (res.data?.issues ?? []) as any[];

  return issues.map((issue) => ({
    key: issue.key,
    summary: issue.fields?.summary ?? "",
    status: issue.fields?.status?.name ?? "Unknown",
    priority: issue.fields?.priority?.name ?? null,
    issueType: issue.fields?.issuetype?.name ?? "Task",
    updated: issue.fields?.updated ?? "",
    dueDate: issue.fields?.duedate ?? null,
    domain: baseUrl,
  }));
}

export async function getJiraBriefing(): Promise<string> {
  const instances = parseInstances();
  if (instances.length === 0) {
    return "⚠️ Jira unavailable: no instances configured";
  }

  const results = await Promise.allSettled(instances.map(fetchIssuesForInstance));

  const failedDomains: string[] = [];
  const allIssues: TaggedIssue[] = results.flatMap((result, i) => {
    if (result.status === "rejected") {
      const domain = normalizeUrl(instances[i].url);
      failedDomains.push(domain);
      console.error(`[jira] ${domain} failed:`, (result.reason as Error).message);
      return [];
    }
    return result.value;
  });

  if (allIssues.length === 0 && failedDomains.length === instances.length) {
    return "⚠️ Jira unavailable: all domains failed";
  }

  if (allIssues.length === 0) {
    return "📋 *Jira*\nNo open tickets assigned to you. 🎉";
  }

  const prompt = `
You are briefing me on my open Jira tickets across multiple Atlassian domains.

Here are my tickets (each tagged with its source domain):
${JSON.stringify(allIssues, null, 2)}

${failedDomains.length > 0 ? `Note: these domains were unreachable — mention this at the end: ${failedDomains.join(", ")}` : ""}

Produce a concise Telegram message (Markdown, with emojis) that:
1. Groups tickets by priority (Highest/High first, then Medium, then Low/None).
2. For each ticket show: key, short summary, status, and the domain it's from (host only, e.g. "amanbank").
3. Flags blockers or overdue due dates.
4. Ends with ONE short actionable recommendation of what to tackle first.

Keep it tight — no preamble, no filler. Start with a header like "📋 *Jira — N open*".
`.trim();

  return askGPTWithRetry(prompt);
}
