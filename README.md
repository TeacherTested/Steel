# Steel

The day's biggest national stories as short questions and answers, with sources on every answer and both sides of every judgment call. The name comes from *steel-manning*: giving the strongest version of a view you might not hold.

## How it works

1. **Each morning, or when you press "Find today's top stories" on `/admin`, Steel looks for the day's biggest stories.** Claude searches the web, picks the stories, researches each one across several outlets and writes a headline, a short summary, and five or six questions with answers. A second pass checks the draft against the research. Serious problems get one rewrite, and anything left is flagged.
2. **The stories go live.** Either you review the drafts and publish them, or Steel publishes them itself. You choose on `/admin`.
3. **Readers tap questions.** The first answers are already written. A follow-up, or a question a reader types in, is written the first time someone taps it, then saved for everyone.
4. **Questions move up when more of the people who see them tap them.** One "Worth asking" question per story keeps its place no matter what.

Judgment calls such as "Is this a good idea?" get a case for and a case against instead of an answer.

### Safeguards

- Source links come from the search results themselves, so Claude can't invent one. An answer without a source is dropped.
- You don't see follow-up and reader-question answers before readers do, so those go through the fact-check automatically. If one fails twice, Steel says it couldn't confirm an answer.
- Reader questions are matched to existing ones first, then reworded neutrally. Off-topic and abusive ones are declined. You can see the original wording; readers can't.
- `READER_DAILY_LIMIT` caps how many AI jobs readers can set off in a day.
- Every answer has a "Report a problem" link. Reports show up on `/admin`.

These lower the chance of a mistake. They don't remove it, so read the stories, before they go live if you can.

## Try it on your computer

You need [Node.js](https://nodejs.org) 22.9 or newer.

```
npm install
cp .env.example .env
npm start
```

Open http://localhost:3000. It starts with a sample edition from December 22, 2026. Put an `ANTHROPIC_API_KEY` and an `ADMIN_PASSWORD` in `.env` to write new stories at http://localhost:3000/admin. There's no database to install; local data goes in the `.data` folder.

## Put it online

You need three things:

| What | Where | Goes in |
| --- | --- | --- |
| A Claude API key | [platform.claude.com](https://platform.claude.com). This is billed separately from a Claude subscription. Set a monthly spending limit there. | `ANTHROPIC_API_KEY` |
| A Postgres database | [Neon](https://neon.tech). Copy the connection string. | `DATABASE_URL` |
| A password you choose | | `ADMIN_PASSWORD` |

Then on [Render](https://render.com), choose **New > Blueprint**, pick this repo, and paste those in when it asks. `render.yaml` sets up the rest. Steel creates its own database tables the first time it starts.

`render.yaml` asks for Render's free plan, where a site goes to sleep when nobody is using it. The first visit after a quiet spell is slow.

### The daily edition

**Every morning** on `/admin` has three settings:

- **Write drafts for me** (the default): five drafts are waiting for you, and yesterday's edition stays up until you publish.
- **Publish automatically**: the stories go live without you. Any with a serious fact-check problem are held back as drafts. If fewer than three pass, nothing is published and yesterday's edition stays up. The site tells readers that stories are published automatically.
- **Off**

The run starts after 4 a.m. in the `TIMEZONE` you set. A free host puts the site to sleep, so Steel can't watch the clock itself. Instead, `.github/workflows/morning.yml` has GitHub visit the site each morning, and any other visit that day also starts the run if it hasn't happened. It happens once a day however many visits there are. If it's interrupted it picks up where it stopped, and if it fails it tries again, up to three times.

If you move the site, change the address in `.github/workflows/morning.yml`. GitHub turns off scheduled jobs in a public repo after 60 days without activity. If that happens, turn it back on from the repo's **Actions** tab.

### What it costs to run

Claude is the main cost. It depends on the number of stories and new questions, not the number of readers, because answers are saved. `/admin` shows a running estimate. To spend less, write fewer stories or lower `READER_DAILY_LIMIT`.

## Changing things

| To change | Edit |
| --- | --- |
| How Steel writes, what counts as fair, how stories are chosen | `src/prompts.js` |
| How questions are ranked | `src/rank.js` |
| Colors and layout | `public/style.css` |
| The reader site | `public/index.html`, `public/app.js` |
| The editor page | `public/admin.js` |
| The database tables | `src/schema.sql`, which runs at every start, so it must be safe to run again |

Run `npm test` after any change. The tests use a stand-in for Claude, so they're free. Set `TEST_DATABASE_URL` to run them on a real Postgres server.

This repo is public. Never commit keys, passwords or `.env`.

## Not built yet

- Reader accounts, bookmarks and email
- An archive page. Old stories stay at their own links.
- Automatic updates to developing stories. Press "Write an updated version" on a live story to get a fresh draft.
- Ads or subscriptions
