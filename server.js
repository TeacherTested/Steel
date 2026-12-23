import { openDb } from './src/db.js';
import { createStore } from './src/store.js';
import { createAI } from './src/ai.js';
import { createNewsroom } from './src/newsroom.js';
import { createAuth } from './src/auth.js';
import { createApp } from './src/app.js';
import { seedSample } from './src/seed.js';
import { clock } from './src/today.js';

const env = process.env;
const secure = env.NODE_ENV === 'production';
const today = clock(env.TIMEZONE || 'America/Los_Angeles');

const db = await openDb({ url: env.DATABASE_URL, dataDir: '.data' });
const store = createStore(db);
if (env.SAMPLE_EDITION !== 'false' && await seedSample(store)) console.log('Added the sample edition.');

await store.initDaily(today().iso);

const ai = createAI({
  apiKey: env.ANTHROPIC_API_KEY,
  model: env.MODEL || 'claude-sonnet-5-6',
  fastModel: env.FAST_MODEL || 'claude-haiku-5-5',
  onUsage: u => store.addUsage(today().iso, u),
});
const readerLimit = Number.isFinite(parseInt(env.READER_DAILY_LIMIT, 10)) ? parseInt(env.READER_DAILY_LIMIT, 10) : 50;
const siteUrl = env.SITE_URL || env.RENDER_EXTERNAL_URL || '';
// While a job is running, visit the site every few minutes so a free host doesn't put it to sleep.
const stayAwake = () => {
  if (!siteUrl) return () => {};
  const timer = setInterval(() => fetch(new URL('/healthz', siteUrl)).catch(() => {}), 5 * 60000);
  return () => clearInterval(timer);
};
const newsroom = createNewsroom({ ai, store, today, readerLimit, stayAwake });
const auth = createAuth({ password: env.ADMIN_PASSWORD, secret: env.SESSION_SECRET, secure });
const app = await createApp({ store, newsroom, auth, today, siteUrl, secure });

const port = env.PORT || 3000;
const server = app.listen(port, err => {
  if (err) throw err;
  console.log(`Steel is running at http://localhost:${port}`);
  if (!ai) console.log('No ANTHROPIC_API_KEY, so Steel can show stories but not write new ones.');
  if (!auth.enabled) console.log('No ADMIN_PASSWORD, so /admin is locked.');
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    server.close(async () => { await db.close().catch(() => {}); process.exit(0); });
    setTimeout(() => process.exit(0), 8000).unref();
  });
}
