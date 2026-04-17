import OpenAI from "openai";

const client = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

const MODEL = "gpt-4o";

export async function askGPT(prompt: string, systemPrompt?: string): Promise<string> {
  const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [];

  if (systemPrompt) {
    messages.push({ role: "system", content: systemPrompt });
  }

  messages.push({ role: "user", content: prompt });

  const response = await client.chat.completions.create({
    model: MODEL,
    messages,
    temperature: 0.4,
  });

  return response.choices[0]?.message?.content?.trim() ?? "";
}

export async function askGPTWithRetry(prompt: string, systemPrompt?: string): Promise<string> {
  try {
    return await askGPT(prompt, systemPrompt);
  } catch (err) {
    console.warn("[llm] first attempt failed, retrying once:", (err as Error).message);
    return await askGPT(prompt, systemPrompt);
  }
}
