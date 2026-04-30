import * as dotenv from "dotenv";
dotenv.config();

import cron from "node-cron";
import { getJiraBriefing } from "./agents/jira";
import { getWeatherBriefing } from "./agents/weather";
import { getCalendarBriefing } from "./agents/calendar";
import { getCanvasBriefing } from "./agents/canvas";
import { SectionResult } from "./agents/types";
import { createBot, sendHtmlMessage, sleep, escapeHtml } from "./telegram";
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

  await bot
    .setMyCommands([
      { command: "brief", description: "Get today's morning briefing" },
      { command: "start", description: "Show welcome message" },
    ])
    .catch((err) => console.warn("[bot] setMyCommands failed:", err.message));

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
