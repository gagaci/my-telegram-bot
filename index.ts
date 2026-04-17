import * as dotenv from "dotenv";
import * as path from "path";
dotenv.config({ path: path.resolve(__dirname, "../envs") });

import cron from "node-cron";
import { getJiraBriefing } from "./agents/jira";
import { getWeatherBriefing } from "./agents/weather";
import { getCalendarBriefing } from "./agents/calendar";
import { createBot, sendLongMessage } from "./telegram";

async function buildBriefing(): Promise<string> {
  const [jira, weather, calendar] = await Promise.allSettled([
    getJiraBriefing(),
    getWeatherBriefing(),
    getCalendarBriefing(),
  ]);

  const section = (label: string, result: PromiseSettledResult<string>): string => {
    if (result.status === "fulfilled") return result.value;
    console.error(`[briefing] ${label} threw:`, (result.reason as Error).message);
    return `⚠️ ${label} failed: ${(result.reason as Error).message}`;
  };

  const date = new Date().toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
  });

  return [
    `☀️ *Good morning — ${date}*`,
    "",
    section("Weather", weather),
    "",
    section("Calendar", calendar),
    "",
    section("Jira", jira),
  ].join("\n");
}

export async function runBriefing(): Promise<string> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) throw new Error("TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID missing");

  const briefing = await buildBriefing();

  // One-shot bot (no polling) for scheduled sends
  const bot = createBot(false);
  await sendLongMessage(bot, chatId, briefing);
  return briefing;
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
      const briefing = await buildBriefing();
      await sendLongMessage(bot, sender, briefing);
    } catch (err) {
      const msg = (err as Error).message;
      console.error("[bot] /brief failed:", msg);
      await bot.sendMessage(sender, `❌ Error: ${msg}`);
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
        const briefing = await buildBriefing();
        await sendLongMessage(bot, chatId, briefing);
      } catch (err) {
        const msg = (err as Error).message;
        console.error("[cron] failed:", msg);
        await bot.sendMessage(chatId, `❌ Morning briefing failed: ${msg}`);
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
