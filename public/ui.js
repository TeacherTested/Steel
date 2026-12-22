// Small helpers shared by the reader site and the editor page. Text from the
// server is always set as text, never as HTML.
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list' && k !== 'form') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter(x => x !== null && x !== undefined && x !== false));
  return el;
}

// Blank lines separate paragraphs; lines that start with "- " are a list.
export function prose(text) {
  const out = [];
  for (const block of text.split(/\n\s*\n/)) {
    let list = null;
    for (const line of block.split('\n').map(l => l.trim()).filter(Boolean)) {
      if (line.startsWith('- ')) {
        if (!list) out.push(list = h('ul'));
        list.append(h('li', {}, line.slice(2)));
      } else {
        list = null;
        out.push(h('p', {}, line));
      }
    }
  }
  return out;
}

export async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new Error('Steel couldn’t be reached. Check your connection and try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Try again in a minute.'), { status: res.status });
  return data;
}

export const sourceLinks = (numbers, sources) => {
  const used = numbers.map(n => sources.find(s => s.n === n)).filter(Boolean);
  return used.length > 0 && h('div', { className: 'src' }, h('span', {}, used.length > 1 ? 'Sources:' : 'Source:'),
    used.map(s => (/^https?:\/\//i.test(s.url || '') ? h('a', { href: s.url, target: '_blank', rel: 'noopener', title: s.title || s.outlet }, s.outlet) : h('span', {}, s.outlet))));
};
