// The editorial work: finding stories, writing them, checking them, and
// answering questions the first time someone taps one.
import * as P from './prompts.js';
import { siteOf } from './outlets.js';

export class NotNow extends Error {} // a message that is safe to show a reader

const RETRY_UNKNOWN_MS = 6 * 3600 * 1000;
const MAX_DEPTH = 3;

export function createNewsroom({ ai, store, today, readerLimit = 50, stayAwake = () => () => {} }) {
  // Keep only source numbers that exist, and drop any marks left in the text.
  const cleaner = sources => {
    const known = new Set(sources.map(s => s.n));
    return {
      nums: list => [...new Set((list ?? []).filter(n => known.has(n)))].slice(0, 6),
      text: t => String(t ?? '').replace(/\s*\[\d+(?:,\s*\d+)*\]/g, '').trim(),
    };
  };

  function readAnswer(x, clean) {
    const sources = clean.nums(x.sources);
    if (!sources.length) return null; // nothing goes out without a source
    if (x.kind === 'judgment') {
      const sides = [[x.side_a_label, x.side_a, 'The case for'], [x.side_b_label, x.side_b, 'The case against']]
        .map(([label, text, usual]) => ({ label: clean.text(label) || usual, text: clean.text(text) }));
      return sides.every(s => s.text) ? { body: '', sides, sources } : null;
    }
    const body = clean.text(x.answer);
    return body ? { body, sides: null, sources } : null;
  }

  const followUpsFrom = (x, clean, taken) => (x.follow_ups ?? []).map(clean.text)
    .filter(t => t && t.length <= 120 && !taken.has(t.toLowerCase())).slice(0, 2)
    .map(t => (taken.add(t.toLowerCase()), t));

  const describe = s => [`Headline: ${s.headline}`, `Summary: ${s.summary} (sources ${s.summarySources.join(', ')})`,
    ...s.questions.map(x => `Question: ${x.text}\n${answerText(x.answer)}`)].join('\n\n');
  const answerText = a => `${a.sides ? a.sides.map(d => `${d.label}: ${d.text}`).join('\n') : a.body} (sources ${a.sources.join(', ')})`;

  const check = async (draft, notes) => (await ai.shape({
    system: P.CHECK_RULES, prompt: P.checkPrompt({ draft, notes }), schema: P.checkSchema, maxTokens: 8000,
  })).problems ?? [];

  // ---- stories ----------------------------------------------------------
  async function writeStory(topic) {
    const { notes, sources } = await ai.research({ system: P.RULES, prompt: P.researchPrompt({ topic, today: today().long }), maxSearches: 7 });
    if (!sources.length) throw new Error('No reporting was found for this story.');
    const clean = cleaner(sources);

    const write = async fixes => {
      const raw = await ai.shape({ system: P.RULES, prompt: P.storyPrompt({ topic, notes, sources, today: today().long, fixes }), schema: P.storySchema });
      const taken = new Set(raw.questions.map(x => x.question.toLowerCase()));
      const kept = raw.questions.slice(0, 7).map(x => {
        const answer = readAnswer(x, clean);
        return answer && { text: clean.text(x.question), kind: x.kind, answer, wants: x.worth_asking && x.kind === 'fact',
          followUps: followUpsFrom(x, clean, taken).map(text => ({ text })) };
      }).filter(Boolean);
      if (kept.length < 3) throw new Error('Too few of the answers had sources to make a story.');
      const pin = kept.find(x => x.wants) ?? kept.filter(x => x.kind === 'fact').at(-1);
      const story = {
        topic: clean.text(raw.topic), headline: clean.text(raw.headline).replace(/\.$/, ''), summary: clean.text(raw.summary),
        summarySources: clean.nums(raw.summary_sources), notes, sources,
        questions: kept.map(({ wants, ...x }) => ({ ...x, pinned: x.text === pin?.text })),
      };
      story.flags = await check(describe(story), notes);
      if (!story.summarySources.length) story.flags.unshift({ where: 'Summary', problem: 'The summary has no source.', serious: true });
      return story;
    };

    // One rewrite when the fact-check finds something serious. Keep whichever came out cleaner.
    const serious = s => s.flags.filter(f => f.serious);
    let story = await write();
    if (serious(story).length) {
      const second = await write(serious(story)).catch(err => { console.error(err); return null; });
      if (second && serious(second).length < serious(story).length) story = second;
    }
    const sites = new Set(sources.map(s => siteOf(s.url)));
    if (sites.size < 3) story.flags.unshift({ where: 'Sources', problem: `Only ${sites.size} separate ${sites.size === 1 ? 'outlet was' : 'outlets were'} found. Steel aims for at least three.`, serious: true });
    return story;
  }

  // One job at a time; the editor page polls its progress.
  let job = { running: false, label: '', done: 0, total: 0, errors: [] };
  function start(label, work) {
    if (!ai) throw new NotNow('Add an ANTHROPIC_API_KEY to research stories.');
    if (job.running) throw new NotNow('Steel is already working on something. Wait for it to finish.');
    job = { running: true, label, done: 0, total: 1, errors: [] };
    const mine = job;
    const rest = stayAwake(); // a free host would otherwise go to sleep partway through
    mine.finished = work(mine)
      .catch(err => { console.error(err); mine.errors.push(err.message); })
      .finally(() => { mine.running = false; rest(); });
    return mine.finished;
  }

  async function pickTopics(count) {
    const avoid = await store.recentHeadlines();
    const found = await ai.research({ system: P.RULES, prompt: P.pickPrompt({ count, today: today().long, avoid }), maxSearches: 8 });
    const { topics } = await ai.shape({
      system: P.RULES, schema: P.pickSchema, maxTokens: 6000,
      prompt: `From these notes, list the ${count} stories to cover, most important first.\n\n<notes>\n${found.notes}\n</notes>`,
    });
    const picks = topics.sort((a, b) => a.rank - b.rank).slice(0, count);
    if (!picks.length) throw new Error('No stories were found.');
    return picks.map(({ topic }) => ({ topic }));
  }

  // Writes each story in the plan as a draft, skipping any already dealt with.
  // One story failing doesn't stop the rest.
  async function writeAll(j, plan, iso, saved = async () => {}) {
    j.total = plan.length;
    for (const [i, x] of plan.entries()) {
      j.label = `Writing story ${i + 1} of ${plan.length}`;
      if (!x.id && !x.error) {
        try {
          x.id = await store.saveStory(await writeStory(x.topic), { editionDate: iso, position: i });
        } catch (err) {
          console.error(err);
          x.error = err.message;
          j.errors.push(`${x.topic.slice(0, 90)}: ${err.message}`);
        }
        await saved();
      }
      j.done = i + 1;
    }
  }

  const draftEdition = (count = 5) => start('Choosing the top stories', async j => writeAll(j, await pickTopics(count), today().iso));

  // ---- the daily edition ------------------------------------------------
  // Nothing here runs on a timer, because a free host puts the site to sleep. Any
  // visit after DAILY_HOUR starts the day's run if nobody has yet, and a scheduled
  // visit each morning (.github/workflows) makes sure there is one.
  const DAILY_HOUR = 4;
  const DAILY_COUNT = 5;
  const FEWEST_TO_PUBLISH = 3; // with fewer, yesterday's edition stays up and the drafts wait
  let finished = '';

  async function checkDaily() {
    const { iso, hour } = today();
    if (!ai || hour < DAILY_HOUR || finished === iso || job.running) return;
    const { mode, from } = await store.dailySetting();
    if (mode === 'off' || iso < from) return;
    const run = await store.claimDaily(iso);
    if (run && !job.running) runDaily(iso, run.plan);
    else if (!run && (await store.dailyRun(iso))?.status === 'done') finished = iso;
  }

  const runDaily = (iso, plan) => start('Choosing the top stories', async j => {
    try {
      if (!plan.some(x => x.id)) plan = plan.map(({ topic }) => ({ topic })); // nothing worked last time, so try them all again
      if (!plan.length) plan = await pickTopics(DAILY_COUNT);
      await store.saveDaily(iso, { plan });
      await writeAll(j, plan, iso, () => store.saveDaily(iso, { plan }));
      const ids = plan.map(x => x.id).filter(Boolean);
      if (!ids.length) throw new Error('None of the stories could be written.');

      let ready = [];
      if ((await store.dailySetting()).mode === 'publish') ready = await store.passed(ids);
      if (ready.length < FEWEST_TO_PUBLISH) ready = [];
      if (ready.length) await store.publishEdition(ready, iso, { auto: true });
      await store.saveDaily(iso, { plan, status: 'done', written: ids.length, published: ready.length });
    } catch (err) {
      await store.saveDaily(iso, { plan, status: 'failed', error: err.message });
      throw err;
    }
  });

  // For the morning visit: a plain word, nothing private.
  async function dailyState() {
    const { iso } = today();
    const { mode, from } = await store.dailySetting();
    if (!ai || mode === 'off') return 'off';
    if (iso < from) return 'scheduled';
    return (await store.dailyRun(iso))?.status ?? 'waiting';
  }

  const draftStory = (topic, replaces) => start(replaces ? 'Writing an updated version' : 'Writing the story', async j => {
    await store.saveStory(await writeStory(topic), { editionDate: replaces?.edition_date ?? today().iso, position: 99, replacesId: replaces?.id ?? null });
    j.done = 1;
  });

  // ---- questions --------------------------------------------------------
  const writing = new Map(); // one answer is written once, however many people tap at the same moment

  async function answerFor(questionId, { editor = false } = {}) {
    const saved = await store.answer(questionId);
    const stale = saved?.unknown && Date.now() - new Date(saved.created_at) > RETRY_UNKNOWN_MS;
    if (saved && !(stale && ai)) return saved;
    if (!ai) throw new NotNow('This question hasn’t been answered yet.');
    if (!writing.has(questionId)) {
      const work = (async () => {
        if (!editor && !await store.takeTurn(today().iso, readerLimit)) {
          throw new NotNow('Steel has answered as many new questions as it can today. Try this one tomorrow.');
        }
        await writeAnswer(questionId);
        return store.answer(questionId);
      })().finally(() => writing.delete(questionId));
      writing.set(questionId, work);
    }
    return writing.get(questionId);
  }

  async function writeAnswer(questionId) {
    const { question, story, trail, sources: known, existing } = await store.context(questionId);
    let sources = known, notes = story.notes, added = '';
    const ask = fixes => ai.shape({
      system: P.RULES, schema: P.answerSchema, maxTokens: 6000,
      prompt: P.answerPrompt({ story, trail, question: question.text, notes, sources, existing: existing.map(x => x.text), fixes }),
    });

    // The notes behind the story often hold the answer. Search only when they don't.
    let raw = notes ? await ask() : null;
    let answer = raw?.supported ? readAnswer(raw, cleaner(sources)) : null;
    if (!answer) {
      const found = await ai.research({ system: P.RULES, prompt: P.answerResearchPrompt({ story, question: question.text, today: today().long }), known, maxSearches: 4 });
      added = found.notes;
      sources = found.sources;
      notes = `${notes}\n\n${added}`;
      raw = await ask();
      answer = raw.supported ? readAnswer(raw, cleaner(sources)) : null;
    }

    // Nobody reviews these before readers see them, so a serious problem means one
    // rewrite, and after that Steel says it couldn't confirm an answer.
    if (answer) {
      const serious = async a => (await check(`Question: ${question.text}\n${answerText(a)}`, notes)).filter(x => x.serious);
      const problems = await serious(answer);
      if (problems.length) {
        raw = await ask(problems.map(x => x.problem));
        answer = raw.supported ? readAnswer(raw, cleaner(sources)) : null;
        if (answer && (await serious(answer)).length) answer = null;
      }
    }

    const fresh = sources.filter(s => !known.some(k => k.n === s.n));
    if (!answer) return store.saveAnswer(questionId, story.id, { answer: { unknown: true, sources: [] }, sources: fresh, notes: added });
    const taken = new Set([...existing.map(x => x.text), question.text].map(t => t.toLowerCase()));
    const followUps = trail.length + 1 < MAX_DEPTH ? followUpsFrom(raw, cleaner(sources), taken) : [];
    return store.saveAnswer(questionId, story.id, { answer, followUps, sources: fresh, notes: added });
  }

  // A reader typed a question: point to one that's there, add it, or explain why not.
  async function ask(storyId, text) {
    if (!ai) throw new NotNow('New questions are turned off right now.');
    const story = await store.story(storyId);
    if (!story || story.status !== 'live') throw new NotNow('This story is no longer taking questions.');
    const first = await store.visibleQuestions(storyId);
    const same = first.find(x => x.text.toLowerCase() === text.toLowerCase());
    if (same) return { result: 'match', questionId: same.id };
    if (!await store.takeTurn(today().iso, readerLimit)) throw new NotNow('Steel has taken as many new questions as it can today. Try again tomorrow.');

    const v = await ai.shape({ system: P.SCREEN_RULES, prompt: P.screenPrompt({ story, existing: first, text }), schema: P.screenSchema, fast: true, maxTokens: 3000 });
    if (v.decision === 'match' && first.some(x => x.id === v.match_id)) return { result: 'match', questionId: v.match_id };
    if (v.decision === 'decline') return { result: 'decline', message: v.reason || 'Steel can only take questions about this story.' };
    const shown = (v.question || text).trim().slice(0, 140);
    const again = first.find(x => x.text.toLowerCase() === shown.toLowerCase());
    if (again) return { result: 'match', questionId: again.id };
    const made = await store.addReaderQuestion(storyId, { text: shown, kind: v.kind, askedAs: text });
    return { result: 'added', question: { ...made, answer: null, followUps: [] } };
  }

  return { draftEdition, draftStory, checkDaily, dailyState, answerFor, ask, job: () => { const { finished, ...rest } = job; return rest; }, enabled: !!ai };
}
