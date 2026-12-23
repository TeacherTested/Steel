import { h, prose, api, sourceLinks } from './ui.js';

const $ = id => document.getElementById(id);
const day = iso => new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
const asOf = t => new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const words = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];

// Each question counts as seen once per reader, which is what makes the ranking fair.
let seen;
try { seen = new Set(JSON.parse(localStorage.getItem('steel-seen') || '[]')); } catch { seen = new Set(); }
function markSeen(story, questions) {
  const ids = questions.map(q => q.id).filter(id => !seen.has(id));
  if (!ids.length) return;
  ids.forEach(id => seen.add(id));
  try { localStorage.setItem('steel-seen', JSON.stringify([...seen].slice(-600))); } catch { /* private browsing */ }
  api(`/stories/${story.id}/seen`, { ids }).catch(() => {});
}

function tapLabel(el, n) {
  el.textContent = `${n.toLocaleString('en-US')} ${n === 1 ? 'tap' : 'taps'}`;
  el.hidden = !n;
}

function question(story, q) {
  const taps = h('small', { className: 'n' });
  tapLabel(taps, q.taps);
  const panel = h('div', { className: 'a', id: `a${q.id}`, hidden: true });
  const button = h('button', { type: 'button', id: `q${q.id}`, 'aria-expanded': 'false', 'aria-controls': panel.id },
    h('span', {}, q.pinned && h('small', {}, 'Worth asking'), q.origin === 'reader' && h('small', {}, 'Asked by a reader'), q.text, taps));
  let counted = false;

  const show = () => {
    const { answer: a } = q;
    panel.setAttribute('aria-busy', 'false');
    if (a.unknown) {
      panel.replaceChildren(h('p', {}, 'Steel couldn’t confirm an answer from reliable reporting yet. It will look again later.'));
      return;
    }
    markSeen(story, q.followUps);
    panel.replaceChildren(
      ...(a.sides ? [h('div', { className: 'sides' }, a.sides.map(s => h('div', {}, h('b', {}, s.label), prose(s.text))))] : prose(a.body)),
      h('div', { className: 'foot' }, sourceLinks(a.sources, story.sources) || h('span'), reporter(q)),
      ...(q.followUps.length ? [h('div', { className: 'fu' }, h('p', {}, 'Next questions'), q.followUps.map(f => question(story, f)))] : []));
  };

  const load = async () => {
    counted = true;
    const waiting = !q.answer;
    if (waiting) {
      panel.setAttribute('aria-busy', 'true');
      panel.replaceChildren(h('p', { className: 'wait pulse', role: 'status' }, 'You’re the first to ask. Steel is checking the reporting and writing an answer. This can take up to a minute.'));
    } else show();
    try {
      const r = await api(`/questions/${q.id}/open`, {});
      tapLabel(taps, r.taps);
      if (waiting) {
        Object.assign(q, { answer: r.answer, followUps: r.followUps });
        story.sources = r.sources;
        show();
      }
    } catch (err) {
      if (!waiting) return; // the answer is on screen; only the count was missed
      counted = false;
      panel.setAttribute('aria-busy', 'false');
      panel.replaceChildren(h('p', { role: 'alert' }, err.message), h('button', { className: 'link', type: 'button', onclick: load }, 'Try again'));
    }
  };

  button.addEventListener('click', () => {
    const open = button.getAttribute('aria-expanded') !== 'true';
    button.setAttribute('aria-expanded', open);
    panel.hidden = !open;
    if (open && !counted) load();
  });
  return h('div', { className: 'q' }, button, panel);
}

function reporter(q) {
  const box = h('div');
  const start = h('button', { className: 'link', type: 'button', onclick: () => {
    const note = h('textarea', { id: `r${q.id}`, rows: 1, maxLength: 500 });
    box.replaceChildren(h('div', { className: 'rep' }, h('label', { htmlFor: note.id }, 'What’s wrong with this answer?'),
      h('form', { onsubmit: async e => {
        e.preventDefault();
        try {
          await api(`/questions/${q.id}/report`, { note: note.value });
          box.replaceChildren(h('p', { role: 'status' }, 'Thanks. The editor will look at it.'));
        } catch (err) { box.append(h('p', { role: 'alert' }, err.message)); }
      } }, note, h('button', { className: 'btn' }, 'Send'))));
    note.focus();
  } }, 'Report a problem');
  box.append(start);
  return box;
}

function askBox(story, list, card) {
  const input = h('textarea', { id: `ask${story.id}`, rows: 1, maxLength: 200 });
  const button = h('button', { className: 'btn' }, 'Ask');
  const say = h('p', { className: 'say', role: 'status', hidden: true });
  const tell = text => { say.textContent = text; say.hidden = !text; };
  const send = async e => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return input.focus();
    button.disabled = true;
    tell('Checking whether someone has asked this already…');
    try {
      const r = await api(`/stories/${story.id}/ask`, { text });
      if (r.result === 'decline') return tell(r.message);
      if (r.result === 'added') list.append(question(story, r.question));
      card.showMore?.();
      const target = card.el.querySelector(`#q${r.questionId ?? r.question.id}`);
      if (!target) return tell('That question is already here, under one of the answers above.');
      input.value = '';
      const reworded = r.question && r.question.text !== text;
      tell(r.result === 'match' ? 'Someone asked that already. Here’s the answer.' : reworded ? `Added, worded neutrally: “${r.question.text}”` : 'Added.');
      if (target.getAttribute('aria-expanded') !== 'true') target.click();
      target.scrollIntoView({ block: 'center' });
      target.focus({ preventScroll: true });
    } catch (err) { tell(err.message); } finally { button.disabled = false; }
  };
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); input.form.requestSubmit(); } });
  return h('div', { className: 'ask' }, h('form', { onsubmit: send }, h('div', {}, h('label', { htmlFor: input.id }, 'Ask your own question'), input), button), say);
}

function share(story) {
  const url = `${location.origin}/story/${story.slug}`;
  return h('button', { className: 'link', type: 'button', onclick: async e => {
    const b = e.currentTarget;
    try {
      if (navigator.share && matchMedia('(pointer:coarse)').matches) return await navigator.share({ title: story.headline, url });
      await navigator.clipboard.writeText(url);
      b.textContent = 'Link copied';
    } catch (err) { if (err.name !== 'AbortError') b.textContent = url; }
  } }, 'Share');
}

function storyCard(story, i, total, canAsk) {
  const list = h('div', { className: 'qs' }, story.questions.map(q => question(story, q)));
  const card = {};
  let more = null;
  if (story.more.length) {
    const n = story.more.length;
    more = h('button', { className: 'link more', type: 'button', onclick: () => {
      card.showMore();
      list.querySelector(`#q${story.more[0].id}`)?.focus();
    } }, `Show ${n} more ${n === 1 ? 'question' : 'questions'}`);
    card.showMore = () => {
      if (!more.isConnected) return;
      more.remove();
      const mine = list.querySelector(`#q${story.questions.at(-1)?.id}`)?.parentElement;
      const extra = story.more.map(q => question(story, q));
      if (mine) mine.after(...extra); else list.append(...extra);
      markSeen(story, story.more);
    };
  }
  card.el = h('article', { className: 'card', id: `s${story.id}` },
    h('div', { className: 'top' }, h('div', {}, h('span', {}, story.topic), total > 1 && h('span', {}, `${i + 1} of ${total}`)), h('h2', {}, story.headline)),
    h('div', { className: 'body' },
      h('div', { className: 'lead' }, h('h3', {}, 'What happened'), prose(story.summary), sourceLinks(story.summarySources, story.sources)),
      h('div', { className: 'meta' }, h('span', {}, `Reported as of ${asOf(story.reportedAt)}${story.auto ? ' · Published automatically' : ''}`), share(story)),
      list, more, canAsk && askBox(story, list, card)));

  new IntersectionObserver((entries, watcher) => {
    if (entries.some(e => e.isIntersecting)) { watcher.disconnect(); markSeen(story, story.questions); }
  }).observe(list);
  return card.el;
}

async function start() {
  const slug = location.pathname.match(/^\/story\/([\w-]+)/)?.[1];
  try {
    const edition = await api('/edition');
    let { stories } = edition;
    if (slug) {
      const at = stories.findIndex(s => s.slug === slug);
      const first = at >= 0 ? stories[at] : (await api(`/stories/${slug}`)).story;
      const card = storyCard(first, 0, 1, edition.canAsk && at >= 0);
      $('cards').replaceChildren(card);
      stories = stories.filter(s => s.slug !== slug);
      $('end').textContent = stories.length ? 'More national stories' : '';
      if (stories.length) $('done').prepend($('end'), h('p', {}, h('a', { href: '/' }, `See all ${stories.length + (at >= 0 ? 1 : 0)}`)));
      $('end').hidden = !stories.length;
      $('index').replaceChildren(...stories.map(s => h('li', {}, h('a', { href: `/story/${s.slug}` }, s.headline))));
      return;
    }
    if (!stories.length) {
      $('cards').replaceChildren(h('p', {}, 'The first stories aren’t out yet. Check back soon.'));
      return;
    }
    $('intro').textContent = `${words[stories.length] ?? stories.length} national ${stories.length === 1 ? 'story' : 'stories'} for ${day(edition.date)}. Tap a question to see what’s known and where it came from.`;
    $('index').replaceChildren(...stories.map(s => h('li', {}, h('a', { href: `#s${s.id}` }, s.headline))));
    $('cards').replaceChildren(...stories.map((s, i) => storyCard(s, i, stories.length, edition.canAsk)));
    $('end').textContent = stories.length === 1 ? 'You’re caught up.' : `That’s all ${(words[stories.length] ?? String(stories.length)).toLowerCase()}. You’re caught up.`;
    $('end').hidden = false;
  } catch (err) {
    $('cards').prepend(h('p', { role: 'alert' }, err.message));
  }
}
start();
