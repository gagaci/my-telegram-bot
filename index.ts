import * as dotenv from "dotenv";
dotenv.config();

import cron from "node-cron";
import { getJiraBriefing } from "./agents/jira";
import { getWeatherBriefing } from "./agents/weather";
import { getCalendarBriefing } from "./agents/calendar";
import { getCanvasBriefing } from "./agents/canvas";
import { SectionResult } from "./agents/types";
import { createBot, sendHtmlMessage, sleep, escapeHtml } from "./telegram";
import { isOAuthConfigured, buildAuthUrl, exchangeCode } from "./agents/jira-auth";
import TelegramBot from "node-telegram-bot-api";

const MESSAGE_DELAY_MS = 500;

function greetingHeader(): string {
  const date = new Date().toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
  return `☀️ <b>Good morning — ${escapeHtml(date)}</b>`;
}

function unwrap(label: string, result: PromiseSettledResult<SectionResult>): SectionResult {
  if (result.status === "fulfilled") return result.value;
  const msg = (result.reason as Error).message;
  console.error(`[briefing] ${label} threw:`, msg);
  return { html: `⚠️ ${label} failed: ${escapeHtml(msg)}`, empty: true };
}

async function buildSections(): Promise<string[]> {
  const [jiraR, weatherR, calendarR, canvasR] = await Promise.allSettled([
    getJiraBriefing(),
    getWeatherBriefing(),
    getCalendarBriefing(),
    getCanvasBriefing(),
  ]);

  const weather = unwrap("Weather", weatherR);
  const calendar = unwrap("Calendar", calendarR);
  const canvas = unwrap("Assignments", canvasR);
  const jira = unwrap("Jira", jiraR);

  const messages: string[] = [];

  // Message 1: greeting + weather (+ calendar-empty nudge)
  const firstParts: string[] = [greetingHeader(), "", weather.html];
  if (calendar.empty && calendar.html === "") {
    const focusKey = jira.topItem ?? canvas.topItem;
    if (focusKey) {
      firstParts.push("");
      firstParts.push(
        `📅 No meetings today — good day to focus on <b>${escapeHtml(focusKey)}</b>`,
      );
    } else {
      firstParts.push("");
      firstParts.push("📅 No meetings today.");
    }
  }
  messages.push(firstParts.join("\n"));

  // Message 2: calendar (only if events exist)
  if (!calendar.empty && calendar.html !== "") {
    messages.push(calendar.html);
  }

  // Message 3: assignments (only if any)
  if (!canvas.empty && canvas.html !== "") {
    messages.push(canvas.html);
  }

  // Message 4: jira focus (only if any)
  if (!jira.empty && jira.html !== "") {
    messages.push(jira.html);
  }

  return messages;
}

async function sendBriefing(bot: TelegramBot, chatId: number | string): Promise<void> {
  const messages = await buildSections();
  for (const [i, msg] of messages.entries()) {
    await sendHtmlMessage(bot, chatId, msg);
    if (i < messages.length - 1) await sleep(MESSAGE_DELAY_MS);
  }
}

export async function runBriefing(): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) throw new Error("TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID missing");

  const bot = createBot(false);
  await sendBriefing(bot, chatId);
}

async function main() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) throw new Error("TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID missing");

  const bot = createBot(true);

  const commands = [
    { command: "brief", description: "Get today's morning briefing" },
    { command: "start", description: "Show welcome message" },
  ];
  if (isOAuthConfigured()) {
    commands.push({ command: "authjira", description: "Connect Jira via OAuth" });
    commands.push({ command: "jiracode", description: "Finish Jira OAuth (paste code here)" });
  }
  await bot.setMyCommands(commands).catch((err) => console.warn("[bot] setMyCommands failed:", err.message));

  bot.onText(/^\/brief(\s|$)/, async (msg) => {
    const sender = msg.chat.id;
    console.log(`[bot] /brief from chat ${sender}`);
    try {
      await bot.sendMessage(sender, "🧠 Building your briefing — one moment…");
      await sendBriefing(bot, sender);
    } catch (err) {
      const errMsg = (err as Error).message;
      console.error("[bot] /brief failed:", errMsg);
      await bot.sendMessage(sender, `❌ Error: ${errMsg}`);
    }
  });

  bot.onText(/^\/start(\s|$)/, async (msg) => {
    await bot.sendMessage(
      msg.chat.id,
      "👋 Morning Briefing Bot online.\nSend /brief to run it on demand.",
    );
  });

  if (isOAuthConfigured()) {
    bot.onText(/^\/authjira(\s|$)/, async (msg) => {
      try {
        const url = buildAuthUrl();
        await bot.sendMessage(
          msg.chat.id,
          `🔑 <b>Connect Jira</b>\n\n1. Open this link and authorize:\n${url}\n\n2. After authorizing, your browser will redirect to a localhost URL. <b>Copy the full URL</b> from the address bar.\n\n3. Send it here with:\n<code>/jiracode &lt;paste URL or just the code=... value&gt;</code>`,
          { parse_mode: "HTML" },
        );
      } catch (err) {
        await bot.sendMessage(msg.chat.id, `❌ ${(err as Error).message}`);
      }
    });

    bot.onText(/^\/jiracode\s+(.+)/, async (msg, match) => {
      const input = (match?.[1] ?? "").trim();
      // Accept either the full redirect URL or just the bare code value
      let code = input;
      try {
        const parsed = new URL(input);
        code = parsed.searchParams.get("code") ?? input;
      } catch {
        // not a URL — treat as raw code
      }
      try {
        await exchangeCode(code);
        await bot.sendMessage(
          msg.chat.id,
          "✅ Jira connected! Tokens will refresh automatically — you won't need to do this again.",
        );
      } catch (err) {
        await bot.sendMessage(msg.chat.id, `❌ Failed to exchange code: ${(err as Error).message}`);
      }
    });
  }

  bot.on("polling_error", (err) => {
    console.error("[bot] polling error:", err.message);
  });

  const cronExpr = process.env.BRIEFING_CRON || "0 8 * * *";
  const tz = process.env.TZ;
  cron.schedule(
    cronExpr,
    async () => {
      console.log(`[cron] firing at ${new Date().toISOString()}`);
      try {
        await sendBriefing(bot, chatId);
      } catch (err) {
        const errMsg = (err as Error).message;
        console.error("[cron] failed:", errMsg);
        try {
          await bot.sendMessage(chatId, `❌ Morning briefing failed: ${errMsg}`);
        } catch (notifyErr) {
          console.error("[cron] failed to notify chat:", (notifyErr as Error).message);
        }
      }
    },
    tz ? { timezone: tz } : undefined,
  );

  console.log(`🤖 Morning bot running. Cron: "${cronExpr}"${tz ? ` (TZ=${tz})` : ""}`);
  console.log(`   Chat ID: ${chatId}`);
  console.log(`   Send /brief in Telegram to trigger on demand.`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error("[fatal]", err);
    process.exit(1);
  });
}
