// Every database query lives here.
import { arrange } from './rank.js';

const STORY = `id, slug, topic, headline, summary, summary_sources, status, position,
  edition_date::text as edition_date, reported_at, replaces_id, published_at, auto`;

export const slugify = text => text.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '')
  .trim().split(/[\s_-]+/).slice(0, 9).join('-');

export function createStore(db) {
  const { q, tx } = db;
  const one = async (sql, params) => (await q(sql, params))[0] ?? null;

  // ---- reading ----------------------------------------------------------
  async function fill(stories, { editor = false } = {}) {
    if (!stories.length) return [];
    const ids = stories.map(s => s.id).join(',');
    const sources = await q(`select story_id, n, outlet, title, url from sources where story_id in (${ids}) order by n`);
    const questions = await q(`select qu.id, qu.story_id, qu.parent_id, qu.text, qu.kind, qu.pinned, qu.origin, qu.position, qu.taps, qu.views,
        ${editor ? 'qu.hidden, qu.asked_as,' : ''}
        a.question_id is not null as answered, a.body, a.sides, a.sources, a.unknown, a.created_at as answered_at
      from questions qu left join answers a on a.question_id = qu.id
      where qu.story_id in (${ids}) ${editor ? '' : 'and not qu.hidden'} order by qu.position, qu.id`);

    return stories.map(s => {
      const mine = questions.filter(x => x.story_id === s.id);
      const shape = x => ({
        id: x.id, text: x.text, kind: x.kind, pinned: x.pinned, origin: x.origin, taps: x.taps,
        ...(editor && { hidden: x.hidden, askedAs: x.asked_as, views: x.views }),
        answer: x.answered ? { body: x.body, sides: x.sides, sources: x.sources, unknown: x.unknown } : null,
        followUps: mine.filter(c => c.parent_id === x.id).map(shape),
      });
      const roots = mine.filter(x => !x.parent_id);
      const order = arrange(roots);
      return {
        id: s.id, slug: s.slug, topic: s.topic, headline: s.headline, summary: s.summary, summarySources: s.summary_sources,
        editionDate: s.edition_date, reportedAt: s.reported_at, auto: s.auto,
        ...(editor && { status: s.status, flags: s.flags, replacesId: s.replaces_id }),
        sources: sources.filter(x => x.story_id === s.id).map(({ n, outlet, title, url }) => ({ n, outlet, title, url })),
        ...(editor ? { questions: roots.map(shape) } : { questions: order.top.map(shape), more: order.more.map(shape) }),
      };
    });
  }

  const live = async () => fill(await q(`select ${STORY} from stories where status = 'live' order by position, id`));
  const bySlug = async slug => (await fill(await q(`select ${STORY} from stories where slug = $1 and status <> 'draft'`, [slug])))[0] ?? null;
  const forEditor = async status => fill(
    await q(`select ${STORY}, flags from stories where status = $1 order by ${status === 'archived' ? 'published_at desc limit 20' : 'position, id'}`, [status]),
    { editor: true });

  // Everything needed to answer one question.
  async function context(questionId) {
    const question = await one(`select qu.*, s.status from questions qu join stories s on s.id = qu.story_id where qu.id = $1`, [questionId]);
    if (!question) return null;
    const story = await one(`select ${STORY}, notes from stories where id = $1`, [question.story_id]);
    const all = await q(`select id, parent_id, text, hidden from questions where story_id = $1 order by id`, [story.id]);
    const trail = [];
    for (let p = question.parent_id; p;) {
      const up = all.find(x => x.id === p);
      trail.unshift(up.text);
      p = up.parent_id;
    }
    const sources = await q(`select n, outlet, title, url from sources where story_id = $1 order by n`, [story.id]);
    return { question, story, trail, sources, existing: all.filter(x => x.id !== question.id) };
  }

  // The visible questions on a story, for matching against a new one.
  const visibleQuestions = id => q(`select id, text from questions where story_id = $1 and not hidden order by id`, [id]);

  const answer = async id => one(`select body, sides, sources, unknown, created_at from answers where question_id = $1`, [id]);
  const followUps = async id => (await q(`select qu.id, qu.text, qu.kind, qu.pinned, qu.origin, qu.taps, a.question_id is not null as answered, a.body, a.sides, a.sources, a.unknown
    from questions qu left join answers a on a.question_id = qu.id where qu.parent_id = $1 and not qu.hidden order by qu.position, qu.id`, [id]))
    .map(x => ({ id: x.id, text: x.text, kind: x.kind, pinned: x.pinned, origin: x.origin, taps: x.taps, followUps: [],
      answer: x.answered ? { body: x.body, sides: x.sides, sources: x.sources, unknown: x.unknown } : null }));

  // ---- writing ----------------------------------------------------------
  const addSources = async (run, storyId, sources) => {
    for (const s of sources) {
      await run(`insert into sources (story_id, n, outlet, title, url) values ($1,$2,$3,$4,$5) on conflict do nothing`,
        [storyId, s.n, s.outlet, s.title ?? '', s.url ?? null]);
    }
  };
  const addAnswer = (run, id, a) => run(
    `insert into answers (question_id, body, sides, sources, unknown) values ($1,$2,$3,$4,$5)
     on conflict (question_id) do update set body = excluded.body, sides = excluded.sides, sources = excluded.sources,
       unknown = excluded.unknown, created_at = now()`,
    [id, a.body ?? '', a.sides ? JSON.stringify(a.sides) : null, JSON.stringify(a.sources ?? []), !!a.unknown]);

  const saveStory = (s, { status = 'draft', editionDate, replacesId = null, position = 0 }) => tx(async run => {
    const [row] = await run(
      `insert into stories (topic, headline, summary, summary_sources, notes, flags, status, position, edition_date, replaces_id, reported_at, published_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,coalesce($11::timestamptz, now()), case when $7 = 'live' then now() end) returning id`,
      [s.topic, s.headline, s.summary, JSON.stringify(s.summarySources), s.notes ?? '', JSON.stringify(s.flags ?? []), status, position, editionDate, replacesId, s.reportedAt ?? null]);
    await run(`update stories set slug = $2 where id = $1`, [row.id, `${slugify(s.headline)}-${row.id}`]);
    await addSources(run, row.id, s.sources);
    const add = async (list, parentId) => {
      for (const [i, x] of list.entries()) {
        const [made] = await run(`insert into questions (story_id, parent_id, text, kind, pinned, position) values ($1,$2,$3,$4,$5,$6) returning id`,
          [row.id, parentId, x.text, x.kind ?? 'fact', !!x.pinned, i]);
        if (x.answer) await addAnswer(run, made.id, x.answer);
        await add(x.followUps ?? [], made.id);
      }
    };
    await add(s.questions, null);
    if (replacesId) { // keep what readers asked; the new version answers them afresh
      await run(`insert into questions (story_id, text, kind, origin, asked_as, position)
        select $1, text, kind, 'reader', asked_as, 50 from questions where story_id = $2 and origin = 'reader' and parent_id is null and not hidden`, [row.id, replacesId]);
    }
    return row.id;
  });

  const saveAnswer = (questionId, storyId, { answer: a, followUps: next = [], sources = [], notes }) => tx(async run => {
    await addSources(run, storyId, sources);
    if (notes) await run(`update stories set notes = notes || $2 where id = $1`, [storyId, `\n\n${notes}`]);
    await addAnswer(run, questionId, a);
    for (const [i, text] of next.entries()) {
      await run(`insert into questions (story_id, parent_id, text, position) values ($1,$2,$3,$4)`, [storyId, questionId, text, i]);
    }
  });

  const addReaderQuestion = (storyId, { text, kind, askedAs }) => one(
    `insert into questions (story_id, text, kind, origin, asked_as, position) values ($1,$2,$3,'reader',$4,50) returning id, text, kind, pinned, origin, taps`,
    [storyId, text, kind, askedAs]);

  // One tap per visitor per question, so nobody can push a question up by pressing it again.
  async function tap(questionId, storyId, visitor) {
    const fresh = await one(`insert into taps (question_id, story_id, visitor) values ($1,$2,$3) on conflict do nothing returning question_id`, [questionId, storyId, visitor]);
    const row = fresh
      ? await one(`update questions set taps = taps + 1, views = greatest(views, taps + 1) where id = $1 returning taps`, [questionId])
      : await one(`select taps from questions where id = $1`, [questionId]);
    return row.taps;
  }
  const seen = (storyId, ids) => q(`update questions set views = views + 1 where story_id = $1 and id = any($2::int[])`, [storyId, ids]);
  const report = (questionId, note) => q(`insert into reports (question_id, note) values ($1,$2)`, [questionId, note]);

  // ---- publishing -------------------------------------------------------
  const publishEdition = (ids, date, { auto = false } = {}) => tx(async run => {
    await run(`update stories set status = 'archived' where status = 'live'`);
    for (const [i, id] of ids.entries()) {
      await run(`update stories set status = 'live', position = $2, edition_date = $3, auto = $4, published_at = now() where id = $1 and status = 'draft'`, [id, i, date, auto]);
    }
  });
  const publishOne = id => tx(async run => {
    const [s] = await run(`select replaces_id from stories where id = $1 and status = 'draft'`, [id]);
    if (!s) return;
    const [old] = s.replaces_id ? await run(`update stories set status = 'archived' where id = $1 and status = 'live' returning position, edition_date::text as d`, [s.replaces_id]) : [];
    const [{ next }] = await run(`select coalesce(max(position) + 1, 0) as next from stories where status = 'live'`);
    await run(`update stories set status = 'live', position = $2, edition_date = coalesce($3::date, edition_date), auto = false, published_at = now() where id = $1`,
      [id, old ? old.position : Number(next), old?.d ?? null]);
  });
  const move = (id, dir) => tx(async run => {
    const [me] = await run(`select status from stories where id = $1`, [id]);
    if (!me) return;
    const list = (await run(`select id from stories where status = $1 order by position, id`, [me.status])).map(x => x.id);
    const i = list.indexOf(id), j = i + dir;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    for (const [n, x] of list.entries()) await run(`update stories set position = $2 where id = $1`, [x, n]);
  });

  // ---- the daily edition ------------------------------------------------
  // mode: 'off', 'draft' (wait for the editor) or 'publish'. from: the first day it runs.
  const dailySetting = async () => (await one(`select value from settings where key = 'daily'`))?.value ?? { mode: 'off', from: '9999-12-31' };
  const setDaily = (mode, day) => tx(async run => {
    const [now] = await run(`select value from settings where key = 'daily'`);
    // Turning it on starts tomorrow, so it never sets off a surprise run.
    const [{ next }] = await run(`select ($1::date + 1)::text as next`, [day]);
    const from = now && now.value.mode !== 'off' ? now.value.from : next;
    await run(`insert into settings (key, value) values ('daily', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify({ mode, from })]);
  });
  const initDaily = async day => { if (!await one(`select 1 as yes from settings where key = 'daily'`)) await setDaily('draft', day); };

  // Hands the day's run to exactly one caller. A run that stopped partway, or
  // failed, can be taken up again after 20 minutes, three tries a day at most.
  const claimDaily = day => one(
    `insert into daily (day) values ($1) on conflict (day) do update
       set status = 'running', attempts = daily.attempts + 1, error = null, updated_at = now()
       where daily.status <> 'done' and daily.attempts < 3 and daily.updated_at < now() - interval '20 minutes'
     returning plan`, [day]);
  const saveDaily = (day, { plan, status = 'running', written = 0, published = 0, error = null }) => q(
    `update daily set plan = $2, status = $3, written = $4, published = $5, error = $6, updated_at = now() where day = $1`,
    [day, JSON.stringify(plan), status, written, published, error]);
  const dailyRun = async day => one(`select status, attempts, written, published, error, updated_at from daily where day = $1`, [day]);
  // Which of these drafts the fact-check found nothing serious in.
  const passed = async ids => {
    const rows = await q(`select id from stories where id = any($1::int[]) and status = 'draft'
      and not exists (select 1 from jsonb_array_elements(flags) f where (f->>'serious')::boolean)`, [ids]);
    return ids.filter(id => rows.some(r => r.id === id));
  };

  // ---- editing ----------------------------------------------------------
  const story = id => one(`select ${STORY} from stories where id = $1`, [id]);
  const editStory = (id, { topic, headline, summary }) => q(
    `update stories set topic = coalesce($2, topic), headline = coalesce($3, headline), summary = coalesce($4, summary) where id = $1`,
    [id, topic ?? null, headline ?? null, summary ?? null]);
  const setStatus = (id, status) => q(`update stories set status = $2 where id = $1`, [id, status]);
  const deleteDraft = id => q(`delete from stories where id = $1 and status = 'draft'`, [id]);
  const editQuestion = (id, { text, hidden }) => q(
    `update questions set text = coalesce($2, text), hidden = coalesce($3, hidden) where id = $1`, [id, text ?? null, hidden ?? null]);
  const pin = id => tx(async run => {
    const [x] = await run(`select story_id from questions where id = $1 and parent_id is null`, [id]);
    if (x) await run(`update questions set pinned = (id = $1) where story_id = $2`, [id, x.story_id]);
  });
  const editAnswer = (id, { body, sides }) => q(
    `update answers set body = $2, sides = $3, unknown = false where question_id = $1`, [id, body ?? '', sides ? JSON.stringify(sides) : null]);
  const clearAnswer = id => q(`delete from answers where question_id = $1`, [id]);
  const resolveReport = id => q(`update reports set resolved = true where id = $1`, [id]);

  // ---- numbers ----------------------------------------------------------
  const addUsage = (day, u) => q(
    `insert into usage (day, searches, input_tokens, output_tokens, cost) values ($1,$2,$3,$4,$5)
     on conflict (day) do update set searches = usage.searches + excluded.searches, input_tokens = usage.input_tokens + excluded.input_tokens,
       output_tokens = usage.output_tokens + excluded.output_tokens, cost = usage.cost + excluded.cost`,
    [day, u.searches, u.input, u.output, u.cost]);
  // Takes one of the day's reader-triggered AI jobs. False once they're used up.
  const takeTurn = async (day, limit) => limit > 0 && !!await one(
    `insert into usage (day, reader_turns) values ($1, 1)
     on conflict (day) do update set reader_turns = usage.reader_turns + 1 where usage.reader_turns < $2 returning day`, [day, limit]);

  async function numbers(day) {
    const [reading] = await q(`select count(*)::int as opened, count(*) filter (where n > 1)::int as second, count(distinct visitor)::int as readers, coalesce(sum(n), 0)::int as taps
      from (select visitor, story_id, count(*) as n from taps where created_at > now() - interval '7 days' group by 1, 2) t`);
    const [spend] = await q(`select coalesce(sum(cost), 0)::float8 as month, coalesce(sum(cost) filter (where day = $1), 0)::float8 as today,
      coalesce(sum(reader_turns) filter (where day = $1), 0)::int as reader_turns from usage where day > $1::date - 30`, [day]);
    const reports = await q(`select r.id, r.note, r.created_at, qu.text as question, qu.id as question_id, s.headline from reports r
      join questions qu on qu.id = r.question_id join stories s on s.id = qu.story_id where not r.resolved order by r.id desc limit 50`);
    return { reading, spend, reports };
  }

  const count = async () => (await one(`select count(*)::int as n from stories`)).n;
  const recentHeadlines = async () => (await q(`select headline from stories where created_at > now() - interval '3 days' order by id desc limit 20`)).map(x => x.headline);

  return { live, bySlug, forEditor, context, visibleQuestions, answer, followUps, saveStory, saveAnswer, addReaderQuestion, tap, seen, report,
    publishEdition, publishOne, move, dailySetting, setDaily, initDaily, claimDaily, saveDaily, dailyRun, passed, story, editStory, setStatus, deleteDraft, editQuestion, pin, editAnswer, clearAnswer,
    resolveReport, addUsage, takeTurn, numbers, count, recentHeadlines };
}
