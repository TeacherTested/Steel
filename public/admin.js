import { h, prose, api, sourceLinks } from './ui.js';

const desk = document.getElementById('desk');
const money = n => `$${n.toFixed(2)}`;
const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
let state, timer, message = '';
const open = new Set(); // stories being reviewed, so a refresh doesn't close them

const act = fn => async e => {
  e?.preventDefault?.();
  const b = e?.submitter ?? e?.currentTarget;
  if (b) b.disabled = true;
  message = '';
  try { await fn(e); } catch (err) {
    if (err.status === 401) return login();
    message = err.message;
  }
  await load();
};
// Two presses for anything that can't be undone or that readers will see at once.
const sure = (label, ask, fn, cls = 'btn alt') => {
  const b = h('button', { className: cls, type: 'button' }, label);
  let armed = false;
  b.addEventListener('click', e => {
    if (armed) return act(fn)(e);
    armed = true;
    b.textContent = ask;
    setTimeout(() => { armed = false; b.textContent = label; }, 5000);
  });
  return b;
};
const button = (label, fn, cls = 'btn alt') => h('button', { className: cls, type: 'button', onclick: act(fn) }, label);
const link = (label, fn) => button(label, fn, 'link');

function login(text = '') {
  clearTimeout(timer);
  const pass = h('input', { type: 'password', id: 'pass', autocomplete: 'current-password' });
  desk.replaceChildren(h('form', { className: 'login', onsubmit: async e => {
    e.preventDefault();
    try { await api('/admin/login', { password: pass.value }); await load(); } catch (err) { login(err.message); }
  } }, h('h1', {}, 'Steel editor'), h('label', { htmlFor: 'pass' }, 'Password'), pass, h('button', { className: 'btn' }, 'Sign in'), h('p', { className: 'msg', role: 'alert' }, text)));
  pass.focus();
}

function editor(fields, save) {
  const made = fields.map(([label, value, kind], i) => {
    const el = kind === 'line' ? h('input', { type: 'text', value }) : h('textarea', { value });
    return { el, node: h('label', {}, label, el), i };
  });
  return h('form', { onsubmit: act(() => save(made.map(m => m.el.value))) }, made.map(m => m.node), h('div', { className: 'bar' }, h('button', { className: 'btn' }, 'Save'), button('Cancel', () => {})));
}

function qa(story, q, child) {
  const box = h('div', { className: `qa${child ? ' child' : ''}${q.hidden ? ' off' : ''}` });
  const a = q.answer;
  const edit = () => box.replaceChildren(editor(
    [['Question', q.text, 'line'], ...(a?.sides ? a.sides.flatMap(s => [['Label', s.label, 'line'], ['Text', s.text]]) : a ? [['Answer', a.body]] : [])],
    v => api(`/admin/questions/${q.id}`, { text: v[0], ...(a?.sides ? { sides: [{ label: v[1], text: v[2] }, { label: v[3], text: v[4] }] } : a ? { body: v[1] } : {}) }, 'PATCH')));
  box.append(
    h('p', { className: 't' }, q.pinned && 'Worth asking: ', q.text),
    q.askedAs ? h('p', { className: 'note' }, `Reader’s own words: “${q.askedAs}”`) : '',
    ...(!a ? [h('p', { className: 'note' }, 'Written the first time a reader taps it.')] : a.unknown ? [h('p', { className: 'note' }, 'No answer could be confirmed. Steel tries again after six hours.')]
      : a.sides ? a.sides.flatMap(s => [h('h4', {}, s.label), ...prose(s.text)]) : prose(a.body)),
    (a && sourceLinks(a.sources, story.sources)) || '',
    h('p', { className: 'note' }, `${plural(q.taps, 'tap', 'taps')} from ${plural(q.views, 'view', 'views')}`),
    h('button', { className: 'link', type: 'button', onclick: edit }, 'Edit'),
    link(q.hidden ? 'Show again' : 'Hide', () => api(`/admin/questions/${q.id}`, { hidden: !q.hidden }, 'PATCH')),
    !child && !q.pinned ? link('Make this “Worth asking”', () => api(`/admin/questions/${q.id}`, { pinned: true }, 'PATCH')) : '',
    state.enabled ? link(a ? 'Write a new answer' : 'Write it now', () => api(`/admin/questions/${q.id}/rewrite`, {})) : '',
    ...q.followUps.map(f => qa(story, f, true)));
  return box;
}

function item(s, kind) {
  const go = name => () => api(`/admin/stories/${s.id}/${name}`, {});
  const box = h('article', { className: 'item' });
  const review = open.has(s.id);
  const serious = s.flags.filter(f => f.serious).length;
  const head = h('div', {}, h('p', { className: 'note' }, `${s.topic} · ${plural(new Set(s.sources.map(x => x.outlet)).size, 'outlet', 'outlets')}${s.replacesId ? ' · updated version of a live story' : ''}`), h('h3', {}, s.headline));
  const editHead = () => head.replaceChildren(editor([['Subject', s.topic, 'line'], ['Headline', s.headline, 'line'], ['What happened', s.summary]],
    ([topic, headline, summary]) => api(`/admin/stories/${s.id}`, { topic, headline, summary }, 'PATCH')));
  box.append(head,
    kind === 'draft' && s.flags.length ? h('p', { className: serious ? 'flag' : 'flag small' }, serious ? `The fact-check raised ${plural(serious, 'serious point', 'serious points')}. Open the story to read ${serious === 1 ? 'it' : 'them'}.` : 'The fact-check raised only small wording points.') : '',
    h('div', { className: 'bar' },
      button(review ? 'Close' : 'Review', () => { review ? open.delete(s.id) : open.add(s.id); }),
      kind === 'draft' ? sure(s.replacesId ? 'Replace the live version' : 'Add to live stories', 'Press again to publish', go('publish')) : '',
      kind === 'live' && state.enabled ? button('Write an updated version', go('update')) : '',
      button('Move up', go('up')), button('Move down', go('down')),
      kind === 'draft' ? sure('Delete', 'Press again to delete', go('delete')) : sure('Take down', 'Press again to take down', go('takedown'))));
  if (review) {
    box.append(
      ...s.flags.map(f => h('p', { className: `flag${f.serious ? '' : ' small'}` }, h('b', {}, `${f.where}: `), f.problem)),
      h('h4', {}, 'What happened'), ...prose(s.summary), sourceLinks(s.summarySources, s.sources) || '',
      h('button', { className: 'link', type: 'button', onclick: editHead }, 'Edit headline and summary'),
      ...s.questions.map(q => qa(s, q, false)));
  }
  return box;
}

const shortDay = iso => new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

// The setting for each morning's edition, and how today's went.
function morning({ mode, from, today, run }) {
  const pick = h('select', { id: 'daily', onchange: act(() => api('/admin/daily', { mode: pick.value })) },
    [['draft', 'Write drafts for me'], ['publish', 'Publish automatically'], ['off', 'Off']]
      .map(([value, label]) => h('option', { value, selected: value === mode }, label)));
  const held = run ? run.written - run.published : 0;
  const status = mode === 'off' ? 'Nothing runs on its own.'
    : today < from ? `Starts ${shortDay(from)}, early in the morning Pacific time.`
    : !run ? 'Today’s edition hasn’t started yet.'
    : run.status === 'running' ? (state.job.running ? 'Today’s edition is being written.' : 'Today’s edition stopped partway. Steel picks it up again when someone next visits.')
    : run.status === 'failed' ? `Today’s edition didn’t finish: ${run.error} ${run.attempts < 3 ? 'Steel will try again later today.' : 'Steel has stopped trying for today.'}`
    : run.published ? `Today: ${plural(run.published, 'story', 'stories')} published${held ? `, ${held} held back for you to check` : ''}.`
    : mode === 'publish' ? 'Today: too few stories passed the fact-check, so nothing was published. The drafts are waiting for you.'
    : `Today: ${plural(run.written, 'draft', 'drafts')} written.`;
  return h('section', { className: 'morning' }, h('label', { htmlFor: 'daily' }, 'Every morning'), pick,
    h('p', { className: run?.status === 'failed' && mode !== 'off' ? 'flag' : 'note' }, status),
    mode === 'publish' ? h('p', { className: 'note' }, 'Steel picks five stories, and holds back any with a serious fact-check problem. The site tells readers that stories are published automatically.') : '');
}

function draw() {
  const { reading: r, spend, job } = state;
  const rate = r.opened ? `${Math.round(100 * r.second / r.opened)}%` : '–';
  const count = h('select', { id: 'count', 'aria-label': 'How many stories' }, [3, 4, 5, 6, 7].map(n => h('option', { value: n, selected: n === 5 }, String(n))));
  const topic = h('input', { type: 'text', id: 'topic', placeholder: 'Or describe one story to add', 'aria-label': 'Describe a story' });
  const newest = state.drafts.filter(d => !d.replacesId).map(d => d.editionDate).sort().at(-1);
  const older = state.drafts.filter(d => !d.replacesId && d.editionDate < newest);
  const current = state.drafts.filter(d => !older.includes(d));
  const fresh = current.filter(d => !d.replacesId).length;
  const replacing = state.live.some(s => s.editionDate >= newest); // this day's edition is already up
  desk.replaceChildren(
    h('header', {}, h('h1', {}, 'Steel editor'), h('span', {}, h('a', { href: '/' }, 'View the site'), ' ', button('Sign out', async () => { await api('/admin/logout', {}); login(); }, 'link'))),
    h('div', { className: 'nums' },
      h('div', {}, h('b', {}, rate), h('span', {}, 'of opened stories got a second tap, last 7 days')),
      h('div', {}, h('b', {}, r.readers.toLocaleString('en-US')), h('span', {}, 'readers who tapped, last 7 days')),
      h('div', {}, h('b', {}, r.taps.toLocaleString('en-US')), h('span', {}, 'questions tapped, last 7 days')),
      h('div', {}, h('b', {}, money(spend.month)), h('span', {}, `estimated Claude cost, 30 days (${money(spend.today)} today)`))),
    state.enabled ? '' : h('p', { className: 'flag' }, 'Steel can’t write stories yet. Add an ANTHROPIC_API_KEY and restart it.'),
    job.running ? h('div', { className: 'job', role: 'status' }, `${job.label}…`, h('progress', { max: job.total, value: job.done })) : '',
    ...job.errors.map(e => h('p', { className: 'flag' }, e)),
    h('p', { className: 'msg', role: 'alert' }, message),
    state.enabled ? morning(state.daily) : '',
    state.enabled && !job.running ? h('div', { className: 'bar' },
      button('Find today’s top stories', () => api('/admin/edition', { count: Number(count.value) }), 'btn'), count,
      h('form', { onsubmit: act(() => api('/admin/stories', { topic: topic.value })) }, topic, h('button', { className: 'btn alt' }, 'Write it'))) : '',
    h('h2', {}, 'Drafts to review'),
    h('p', { className: 'note' }, state.drafts.length ? 'Readers can’t see these yet. Check each one, then publish.' : 'No drafts right now.'),
    ...current.map(s => item(s, 'draft')),
    fresh ? sure(replacing ? `Replace all ${state.live.length} live stories with ${fresh === 1 ? 'this 1 draft' : `these ${fresh} drafts`}` : `Publish ${plural(fresh, 'draft', 'drafts')} as the new edition`,
      'This takes down the live stories. Press again.', () => api('/admin/publish', {}), replacing ? 'btn alt' : 'btn') : '',
    older.length ? h('h2', {}, 'Drafts from earlier days') : '',
    ...older.map(s => item(s, 'draft')),
    h('h2', {}, 'Live now'),
    state.live.length ? '' : h('p', { className: 'note' }, 'Nothing is live.'),
    ...state.live.map(s => item(s, 'live')),
    h('h2', {}, 'Reported problems'),
    state.reports.length ? '' : h('p', { className: 'note' }, 'None.'),
    ...state.reports.map(p => h('div', { className: 'item' }, h('p', { className: 'note' }, p.headline), h('p', {}, h('b', {}, p.question)), h('p', {}, p.note || 'No details given.'), button('Done', () => api(`/admin/reports/${p.id}/resolve`, {})))),
    state.archived.length ? h('h2', {}, 'Earlier stories') : '',
    ...state.archived.map(s => h('div', { className: 'item' }, h('a', { href: `/story/${s.slug}` }, s.headline), h('div', { className: 'bar' }, h('span', { className: 'note' }, s.editionDate), sure('Make live again', 'Press again to publish', () => api(`/admin/stories/${s.id}/restore`, {}))))));
}

async function load() {
  clearTimeout(timer);
  try { state = await api('/admin/state'); } catch (err) {
    if (err.status === 401) return login();
    desk.prepend(h('p', { className: 'msg', role: 'alert' }, err.message));
    return;
  }
  draw();
  if (state.job.running) timer = setTimeout(watch, 3000);
}
// While stories are being written, poll the job only, so an edit in progress isn't wiped.
async function watch() {
  try {
    const job = await api('/admin/job');
    if (!job.running || job.done !== state.job.done) {
      if (!desk.querySelector('.item form')) return load();
    }
    const bar = desk.querySelector('.job');
    if (bar && job.running) bar.replaceChildren(`${job.label}…`, h('progress', { max: job.total, value: job.done }));
  } catch { /* try again below */ }
  timer = setTimeout(watch, 3000);
}
api('/admin/session').then(s => (s.editor ? load() : login(s.enabled ? '' : 'Set ADMIN_PASSWORD, then restart Steel.')), err => login(err.message));
