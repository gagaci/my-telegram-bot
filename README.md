# Morning Bot

Personal Telegram morning briefing bot. It collects your day-start context from weather, calendar, Canvas assignments, and Jira, then sends a concise briefing every morning or on demand.

## Features

- Sends a scheduled morning briefing.
- Supports on-demand briefing from Telegram.
- Combines multiple sections:
  - weather
  - calendar
  - Canvas assignments
  - Jira focus items
- Keeps sections independent, so one failing source does not block the whole briefing.
- Sends Telegram messages as HTML with safe escaping and message splitting.

## Commands

```text
/start
/brief
```

## Environment Variables

Create a local `.env` file. Do not commit real tokens.

```text
# Telegram
TELEGRAM_BOT_TOKEN=your_bot_token
TELEGRAM_CHAT_ID=your_chat_id

# Schedule
BRIEFING_CRON=0 8 * * *
TZ=Asia/Tashkent

# OpenAI
OPENAI_API_KEY=your_openai_key

# Weather
OPENWEATHER_API_KEY=your_openweather_key
CITY=Tashkent

# Google Calendar
GOOGLE_CALENDAR_ICAL_URL_1=your_private_ical_url
GOOGLE_CALENDAR_ICAL_URL_2=

# Canvas
CANVAS_API_TOKEN=your_canvas_token
CANVAS_BASE_URL=https://worldclassroom.webster.edu

# Jira
JIRA_INSTANCES=[{"url":"https://example.atlassian.net","email":"you@example.com","token":"your_jira_token","projects":["ABC"]}]
```

Required for the bot itself:

- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_CHAT_ID`

Required only for enabled sections:

- Weather: `OPENWEATHER_API_KEY`, `CITY`
- Calendar: one or more `GOOGLE_CALENDAR_ICAL_URL_*` values
- Canvas: `CANVAS_API_TOKEN`, `CANVAS_BASE_URL`
- Jira: `JIRA_INSTANCES`
- OpenAI-powered summaries: `OPENAI_API_KEY`

## Local Setup

```bash
cd /Users/khabibulloh/mine/morning-bot
npm install
npm run dev
```

Run one briefing without waiting for cron:

```bash
npm run brief
```

## Scripts

```bash
npm run dev      # Run locally with ts-node
npm start        # Same as dev in this project
npm run build    # Compile TypeScript
npm run brief    # Send one briefing
```

## Schedule

Default schedule:

```text
0 8 * * *
```

That means every day at 08:00 in `TZ`, if `TZ` is set.

## Security Notes

- Keep real credentials in `.env`, Railway variables, or another secret store.
- Do not commit files containing real API tokens.
- Private Google Calendar iCal URLs act like secrets because anyone with the URL can read that calendar feed.
- Rotate tokens if they were shared or committed accidentally.

## Troubleshooting

- If the bot does not start, check `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`.
- If scheduled messages do not arrive, check `BRIEFING_CRON`, `TZ`, and whether the process is still running.
- If one briefing section fails, check that section's API key or source URL first.
