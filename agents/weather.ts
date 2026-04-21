import axios from "axios";
import { askGPTWithRetry } from "../llm";
import { escapeHtml } from "../telegram";
import { SectionResult } from "./types";

type ForecastBlock = {
  time: string;
  tempC: number;
  feelsLikeC: number;
  description: string;
  windMs: number;
  rainMm: number | null;
  pop: number;
};

export async function getWeatherBriefing(): Promise<SectionResult> {
  const apiKey = process.env.OPENWEATHER_API_KEY;
  const city = process.env.CITY;

  if (!apiKey || !city) {
    return { html: "⚠️ Weather unavailable: missing API key or city", empty: true };
  }

  try {
    const res = await axios.get("https://api.openweathermap.org/data/2.5/forecast", {
      params: { q: city, appid: apiKey, units: "metric", cnt: 8 },
      timeout: 10000,
    });

    const blocks: ForecastBlock[] = (res.data?.list ?? []).map((b: any) => ({
      time: b.dt_txt,
      tempC: b.main?.temp,
      feelsLikeC: b.main?.feels_like,
      description: b.weather?.[0]?.description ?? "",
      windMs: b.wind?.speed ?? 0,
      rainMm: b.rain?.["3h"] ?? null,
      pop: b.pop ?? 0,
    }));

    const prompt = `
You are writing a short weather briefing for a Telegram message using HTML parse mode.

Forecast data for ${city} (24 hours, 3-hour blocks):
${JSON.stringify(blocks, null, 2)}

Output EXACTLY this template, filling in the three bracketed sections. Do not add or remove anything else.

🌤️ <b>Weather — ${city}</b>

[1–2 sentence plain-language summary of today's conditions, mentioning key shifts like rain or wind with approximate times]

[1 sentence about notable wind or precipitation windows, or "Clear day, no surprises."]

👗 <b>Outfit Tip</b>: [one concise clothing recommendation]

Rules:
- Use only these HTML tags: <b>, <i>. No Markdown asterisks.
- Keep each bracketed section to one short paragraph.
- Use Celsius.
- Be deterministic and factual — no creative flourishes, no "enjoy your day!".
`.trim();

    const html = await askGPTWithRetry(prompt);
    return { html, empty: false };
  } catch (err) {
    console.error("[weather] fetch failed:", (err as Error).message);
    return { html: `⚠️ Weather unavailable: ${escapeHtml((err as Error).message)}`, empty: true };
  }
}
