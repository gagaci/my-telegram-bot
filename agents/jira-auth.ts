import axios from "axios";
import fs from "fs";
import path from "path";

const TOKEN_URL = "https://auth.atlassian.com/oauth/token";
const AUTH_URL = "https://auth.atlassian.com/authorize";

// Store tokens in a persistent file. On Railway, mount a volume at /data.
// Falls back to cwd so local dev works without a volume.
const TOKEN_FILE = process.env.JIRA_TOKEN_FILE ?? "/data/jira-tokens.json";

export interface OAuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // ms epoch
}

export function isOAuthConfigured(): boolean {
  return !!(process.env.JIRA_OAUTH_CLIENT_ID && process.env.JIRA_OAUTH_CLIENT_SECRET);
}

function readTokens(): OAuthTokens | null {
  try {
    return JSON.parse(fs.readFileSync(TOKEN_FILE, "utf8")) as OAuthTokens;
  } catch {
    // Fallback: a pre-seeded refresh token in env (useful for first deploy)
    const envRefresh = process.env.JIRA_REFRESH_TOKEN;
    if (envRefresh) {
      return { accessToken: "", refreshToken: envRefresh, expiresAt: 0 };
    }
    return null;
  }
}

function writeTokens(t: OAuthTokens): void {
  try {
    fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
    fs.writeFileSync(TOKEN_FILE, JSON.stringify(t, null, 2));
  } catch (err) {
    console.warn("[jira-auth] could not persist tokens:", (err as Error).message);
  }
}

/** Returns the Atlassian authorization URL. Send this to the user. */
export function buildAuthUrl(): string {
  const clientId = process.env.JIRA_OAUTH_CLIENT_ID;
  if (!clientId) throw new Error("JIRA_OAUTH_CLIENT_ID not set");

  const params = new URLSearchParams({
    audience: "api.atlassian.com",
    client_id: clientId,
    scope: "read:jira-user read:jira-work offline_access",
    // A real redirect_uri must be registered in the Atlassian app settings.
    // Using localhost is fine — the user just copies the ?code= from the browser URL bar.
    redirect_uri: "http://localhost/jira-callback",
    state: "morning-bot",
    response_type: "code",
    prompt: "consent",
  });

  return `${AUTH_URL}?${params}`;
}

/** Exchange the one-time code (from the redirect URL) for tokens and persist them. */
export async function exchangeCode(code: string): Promise<void> {
  const res = await axios.post(TOKEN_URL, {
    grant_type: "authorization_code",
    client_id: process.env.JIRA_OAUTH_CLIENT_ID,
    client_secret: process.env.JIRA_OAUTH_CLIENT_SECRET,
    code,
    redirect_uri: "http://localhost/jira-callback",
  });

  writeTokens({
    accessToken: res.data.access_token,
    refreshToken: res.data.refresh_token,
    expiresAt: Date.now() + res.data.expires_in * 1000,
  });
}

/**
 * Returns a valid Bearer access token, refreshing automatically when expired.
 * Throws if no tokens are stored yet (user needs to run /authjira).
 */
export async function getAccessToken(): Promise<string> {
  const tokens = readTokens();
  if (!tokens) {
    throw new Error("Jira not authenticated. Run /authjira in Telegram to connect.");
  }

  // Still valid with 1-minute buffer
  if (tokens.accessToken && Date.now() < tokens.expiresAt - 60_000) {
    return tokens.accessToken;
  }

  // Refresh
  const res = await axios.post(TOKEN_URL, {
    grant_type: "refresh_token",
    client_id: process.env.JIRA_OAUTH_CLIENT_ID,
    client_secret: process.env.JIRA_OAUTH_CLIENT_SECRET,
    refresh_token: tokens.refreshToken,
  });

  const updated: OAuthTokens = {
    accessToken: res.data.access_token,
    // Atlassian may or may not rotate the refresh token — handle both
    refreshToken: res.data.refresh_token ?? tokens.refreshToken,
    expiresAt: Date.now() + res.data.expires_in * 1000,
  };

  writeTokens(updated);
  console.log("[jira-auth] access token refreshed");
  return updated.accessToken;
}
