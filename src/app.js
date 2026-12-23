import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { NotNow } from './newsroom.js';
import { readCookies } from './auth.js';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const esc = t => String(t).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const intOf = v => (/^\d{1,9}$/.test(v) ? Number(v) : 0);
const textOf = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const longText = (v, max) => (typeof v === 'string' ? v.replace(/\r/g, '').trim().slice(0, max) : undefined);

export async function createApp({ store, newsroom, auth, today, siteUrl = '', secure = false }) {
  const page = await readFile(`${PUBLIC}index.html`, 'utf8');
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet({
    contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], styleSrc: ["'self'"], scriptSrc: ["'self'"], imgSrc: ["'self'", 'data:'], fontSrc: ["'self'"], upgradeInsecureRequests: secure ? [] : null } },
    strictTransportSecurity: secure && { includeSubDomains: false }, // leave other sites on the same domain alone
  }));
  app.use(express.json({ limit: '40kb' }));

  const limit = (max, minutes) => rateLimit({
    windowMs: minutes * 60000, limit: max, standardHeaders: 'draft-7', legacyHeaders: false,
    handler: (req, res) => res.status(429).json({ error: 'That’s a lot of requests at once. Wait a few minutes and try again.' }),
  });

  // A random id with nothing personal in it, so one reader counts once per question.
  const visitor = (req, res) => {
    let id = readCookies(req).steel_reader;
    if (!/^[0-9a-f-]{36}$/.test(id || '')) {
      id = randomUUID();
      res.cookie('steel_reader', id, { httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: 180 * 24 * 3600 * 1000 });
    }
    return id;
  };

  // ---- pages ------------------------------------------------------------
  // The headlines and summaries are in the HTML itself, so search engines and link
  // previews see them and the page shows something before its script runs.
  function render(res, stories, focus) {
    const title = focus ? `${focus.headline} | Steel` : 'Steel: the news, one question at a time';
    const about = focus?.summary ?? 'The day’s biggest national stories as short questions and answers, with sources and both sides of every judgment call.';
    const url = siteUrl ? `${siteUrl.replace(/\/$/, '')}${focus ? `/story/${focus.slug}` : '/'}` : '';
    const head = `<title>${esc(title)}</title>
<meta name="description" content="${esc(about)}">
<meta property="og:title" content="${esc(focus?.headline ?? 'Steel')}">
<meta property="og:description" content="${esc(about)}">
<meta property="og:type" content="${focus ? 'article' : 'website'}">${url ? `
<meta property="og:url" content="${esc(url)}">
<link rel="canonical" href="${esc(url)}">` : ''}`;
    const list = stories.map(s => `<article class="card"><div class="top"><div><span>${esc(s.topic)}</span></div><h2>${esc(s.headline)}</h2></div><div class="body"><p>${esc(s.summary)}</p></div></article>`).join('');
    // Say what actually happened: some editions go live without an editor reading them first.
    const auto = stories.some(s => s.auto);
    const chosen = auto
      ? 'Stories are chosen, written and published automatically each morning. Any story with a serious problem in the fact-check is held back for an editor.'
      : 'An editor reviews each story before it appears.';
    const written = auto
      ? 'Answers are checked by a second AI pass, not by a person, so they can contain mistakes.'
      : 'The editor reviews the first set of answers on each story. Answers to follow-ups and reader questions are written the first time someone taps them and checked by a second AI pass, so they can contain mistakes.';
    res.type('html').send(page.replace('<!--head-->', () => head).replace('<!--stories-->', () => list).replace('<!--chosen-->', chosen).replace('<!--written-->', written));
  }
  // Starting the day's edition never holds up or breaks the page.
  const daily = () => newsroom.checkDaily().catch(err => console.error('Daily edition:', err));
  app.get('/', async (req, res) => { visitor(req, res); daily(); render(res, await store.live()); });
  app.get('/story/:slug', async (req, res) => {
    const story = await store.bySlug(req.params.slug);
    if (!story) return res.redirect(302, '/');
    visitor(req, res);
    render(res, [story], story);
  });
  app.get('/admin', (req, res) => res.set('X-Robots-Tag', 'noindex').sendFile(`${PUBLIC}admin.html`));
  // The host asks for this every few seconds. It must not touch the database, or a
  // database that sleeps when idle would never sleep. Steel won't start without one anyway.
  app.get('/healthz', (req, res) => res.json({ ok: true }));
  app.use(express.static(PUBLIC, { index: false, maxAge: secure ? '1h' : 0 }));

  // ---- readers ----------------------------------------------------------
  const pub = express.Router();
  pub.use(limit(400, 5));
  pub.get('/edition', async (req, res) => {
    const stories = await store.live();
    res.json({ canAsk: newsroom.enabled, date: stories.map(s => s.editionDate).sort().at(-1) ?? null, stories });
  });
  // The scheduled morning visit asks this until the edition is finished.
  pub.get('/daily', async (req, res) => { await daily(); res.set('Cache-Control', 'no-store').json({ state: await newsroom.dailyState() }); });
  pub.get('/stories/:slug', async (req, res) => {
    const story = await store.bySlug(req.params.slug);
    return story ? res.json({ story }) : res.status(404).json({ error: 'That story isn’t here.' });
  });
  const publicQuestion = async id => {
    const c = id && await store.context(id);
    return c && !c.question.hidden && c.question.status !== 'draft' ? c.question : null;
  };
  // Opening a question counts the tap and returns the answer, writing it first if need be.
  pub.post('/questions/:id/open', async (req, res) => {
    const question = await publicQuestion(intOf(req.params.id));
    if (!question) return res.status(404).json({ error: 'That question is no longer here.' });
    const taps = await store.tap(question.id, question.story_id, visitor(req, res));
    const a = await newsroom.answerFor(question.id);
    const story = (await store.bySlug((await store.story(question.story_id)).slug));
    res.json({ taps, answer: { body: a.body, sides: a.sides, sources: a.sources, unknown: a.unknown }, followUps: await store.followUps(question.id), sources: story.sources });
  });
  pub.post('/stories/:id/seen', async (req, res) => {
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).filter(Number.isInteger).slice(0, 40);
    if (ids.length) await store.seen(intOf(req.params.id), ids);
    res.json({ ok: true });
  });
  pub.post('/stories/:id/ask', limit(12, 15), async (req, res) => {
    const text = textOf(req.body?.text, 200);
    if (text.length < 8) return res.status(400).json({ error: 'Type a full question first.' });
    res.json(await newsroom.ask(intOf(req.params.id), text));
  });
  pub.post('/questions/:id/report', limit(12, 15), async (req, res) => {
    const question = await publicQuestion(intOf(req.params.id));
    if (question) await store.report(question.id, textOf(req.body?.note, 500));
    res.json({ ok: true });
  });

  // ---- editor -----------------------------------------------------------
  const ed = express.Router();
  ed.get('/session', (req, res) => res.json({ editor: auth.isEditor(req), enabled: auth.enabled }));
  ed.post('/login', limit(10, 15), (req, res) => {
    if (auth.login(res, req.body?.password)) return res.json({ ok: true });
    res.status(401).json({ error: auth.enabled ? 'That password didn’t match.' : 'Set ADMIN_PASSWORD, then restart Steel.' });
  });
  ed.use((req, res, next) => (auth.isEditor(req) ? next() : res.status(401).json({ error: 'Sign in first.' })));
  ed.post('/logout', (req, res) => { auth.logout(res); res.json({ ok: true }); });
  ed.get('/job', (req, res) => res.json(newsroom.job()));
  ed.get('/state', async (req, res) => {
    const { iso } = today();
    const [drafts, live, archived, numbers, setting, run] = await Promise.all([store.forEditor('draft'), store.forEditor('live'), store.forEditor('archived'), store.numbers(iso), store.dailySetting(), store.dailyRun(iso)]);
    res.json({ enabled: newsroom.enabled, job: newsroom.job(), daily: { ...setting, today: iso, run }, drafts, live, archived: archived.map(({ id, slug, headline, editionDate }) => ({ id, slug, headline, editionDate })), ...numbers });
  });
  ed.post('/daily', async (req, res) => {
    const mode = req.body?.mode;
    if (!['off', 'draft', 'publish'].includes(mode)) return res.status(400).json({ error: 'Choose one of the three settings.' });
    await store.setDaily(mode, today().iso);
    res.json({ ok: true });
  });
  ed.post('/edition', (req, res) => {
    newsroom.draftEdition(Math.min(8, Math.max(1, Number(req.body?.count) || 5)));
    res.status(202).json({ ok: true });
  });
  ed.post('/stories', (req, res) => {
    const topic = textOf(req.body?.topic, 400);
    if (topic.length < 10) return res.status(400).json({ error: 'Describe the story in a sentence.' });
    newsroom.draftStory(topic);
    res.status(202).json({ ok: true });
  });
  ed.post('/publish', async (req, res) => {
    // Only the newest day's drafts. Ones left over from earlier days are added one at a time.
    const drafts = (await store.forEditor('draft')).filter(s => !s.replacesId);
    const newest = drafts.map(s => s.editionDate).sort().at(-1);
    const ids = drafts.filter(s => s.editionDate === newest).map(s => s.id);
    if (!ids.length) return res.status(400).json({ error: 'There are no new drafts to publish.' });
    await store.publishEdition(ids, today().iso);
    res.json({ ok: true });
  });
  ed.post('/stories/:id/:action', async (req, res) => {
    const id = intOf(req.params.id);
    const story = await store.story(id);
    if (!story) return res.status(404).json({ error: 'That story isn’t here.' });
    const actions = {
      publish: () => store.publishOne(id),
      takedown: () => store.setStatus(id, 'archived'),
      restore: () => store.setStatus(id, 'live'),
      delete: () => store.deleteDraft(id),
      up: () => store.move(id, -1),
      down: () => store.move(id, 1),
      update: () => { newsroom.draftStory(`${story.headline}. ${story.summary}`, story); },
    };
    const act = Object.hasOwn(actions, req.params.action) && actions[req.params.action];
    if (!act) return res.status(404).json({ error: 'Unknown action.' });
    await act();
    res.json({ ok: true });
  });
  ed.patch('/stories/:id', async (req, res) => {
    const pick = (k, max) => textOf(req.body?.[k], max) || undefined;
    await store.editStory(intOf(req.params.id), { topic: pick('topic', 60), headline: pick('headline', 160), summary: pick('summary', 900) });
    res.json({ ok: true });
  });
  ed.patch('/questions/:id', async (req, res) => {
    const id = intOf(req.params.id), { text, hidden, body, sides, pinned } = req.body ?? {};
    await store.editQuestion(id, { text: textOf(text, 140) || undefined, hidden: typeof hidden === 'boolean' ? hidden : undefined });
    if (pinned === true) await store.pin(id);
    if (Array.isArray(sides) && sides.length === 2) {
      await store.editAnswer(id, { sides: sides.map(s => ({ label: textOf(s?.label, 60), text: longText(s?.text, 1500) ?? '' })) });
    } else if (longText(body, 3000)) await store.editAnswer(id, { body: longText(body, 3000) });
    res.json({ ok: true });
  });
  ed.post('/questions/:id/rewrite', async (req, res) => {
    const id = intOf(req.params.id);
    if (!newsroom.enabled) throw new NotNow('Add an ANTHROPIC_API_KEY to write answers.');
    if (!await store.context(id)) return res.status(404).json({ error: 'That question isn’t here.' });
    await store.clearAnswer(id);
    await newsroom.answerFor(id, { editor: true });
    res.json({ ok: true });
  });
  ed.post('/reports/:id/resolve', async (req, res) => { await store.resolveReport(intOf(req.params.id)); res.json({ ok: true }); });

  app.use('/api/admin', ed);
  app.use('/api', pub);
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use((req, res) => res.redirect(302, '/'));
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof NotNow) return res.status(503).json({ error: err.message });
    if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') return res.status(400).json({ error: 'That request couldn’t be read.' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on Steel’s side. Try again in a minute.' });
  });
  return app;
}
