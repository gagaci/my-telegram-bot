import axios from "axios";
import { askGPTWithRetry } from "../llm";

type ForecastBlock = {
  time: string;
  tempC: number;
  feelsLikeC: number;
  description: string;
  windMs: number;
  rainMm: number | null;
  pop: number;
};

export async function getWeatherBriefing(): Promise<string> {
  const apiKey = process.env.OPENWEATHER_API_KEY;
  const city = process.env.CITY;

  if (!apiKey || !city) {
    return "⚠️ Weather unavailable: missing API key or city";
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
Here is the 24-hour forecast for ${city} in 3-hour blocks:
${JSON.stringify(blocks, null, 2)}

Write a short, friendly Telegram weather briefing (Markdown + emojis) that:
1. Starts with a header like "🌤️ *Weather — ${city}*".
2. Summarizes today's conditions in plain language (high/low, key shifts).
3. Flags rain windows or strong wind with specific times ("rain likely around 3pm").
4. Gives ONE outfit recommendation.

Be concise. No raw numbers dumped — translate into human advice.
`.trim();

    return askGPTWithRetry(prompt);
  } catch (err) {
    console.error("[weather] fetch failed:", (err as Error).message);
    return "⚠️ Weather unavailable";
  }
}
