// Every call to Claude goes through here. Two kinds of call:
//   research() searches the web and returns notes in which each sourced statement
//              carries a mark such as [3]. The marks come from the API's own
//              citations, so a link shown to readers is always a page that was found.
//   shape()    turns those notes into JSON in a fixed format.
import Anthropic from '@anthropic-ai/sdk';
import { outletName } from './outlets.js';

// Dollars per million tokens, used only for the spending estimate on /admin.
// Check https://platform.claude.com/docs/en/about-claude/pricing when you change models.
const PRICES = {
  'claude-opus-5-6': [4, 20],
  'claude-sonnet-5-6': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5],
};
const SEARCH_PRICE = 0.01;

export class AIError extends Error {}

export class SourceBook {
  constructor(known = []) {
    this.list = known.map(s => ({ ...s }));
    this.byUrl = new Map(this.list.filter(s => s.url).map(s => [s.url, s]));
  }
  cite({ url, title }) {
    if (!/^https?:\/\//i.test(url || '')) return null;
    let s = this.byUrl.get(url);
    if (!s) {
      s = { n: Math.max(0, ...this.list.map(x => x.n)) + 1, url, title: title || '', outlet: outletName(url) };
      this.list.push(s);
      this.byUrl.set(url, s);
    }
    return s.n;
  }
}

export function readNotes(content, book) {
  let out = '';
  for (const block of content) {
    if (block.type !== 'text') continue;
    const marks = [...new Set((block.citations || [])
      .filter(c => c.type === 'web_search_result_location').map(c => book.cite(c)).filter(Boolean))];
    out += block.text + marks.map(n => `[${n}]`).join('');
  }
  return out;
}

export function createAI({ apiKey, model, fastModel, client, onUsage = () => {} }) {
  if (!apiKey && !client) return null;
  const api = client ?? new Anthropic({ apiKey });

  const call = async params => {
    const res = await api.messages.create(params);
    const [inPrice, outPrice] = PRICES[params.model] ?? PRICES['claude-opus-5-6'];
    const u = res.usage ?? {};
    const input = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
    const output = u.output_tokens ?? 0;
    const searches = u.server_tool_use?.web_search_requests ?? 0;
    await onUsage({ input, output, searches, cost: (input * inPrice + output * outPrice) / 1e6 + searches * SEARCH_PRICE });
    return res;
  };

  async function research({ system, prompt, known = [], maxSearches = 6 }) {
    const book = new SourceBook(known);
    const messages = [{ role: 'user', content: prompt }];
    const tools = [{
      type: 'web_search_20250305',
      name: 'web_search',
      max_uses: maxSearches,
      user_location: { type: 'approximate', country: 'US' },
    }];
    let notes = '';
    for (let turn = 0; turn < 6; turn++) {
      const res = await call({ model, max_tokens: 12000, system, messages, tools });
      notes += readNotes(res.content, book);
      if (res.stop_reason === 'pause_turn') { // a long search; hand it back to carry on
        messages.push({ role: 'assistant', content: res.content });
        continue;
      }
      if (res.stop_reason === 'end_turn' || res.stop_reason === 'max_tokens') return { notes, sources: book.list };
      throw new AIError(`Research stopped early (${res.stop_reason}).`);
    }
    return { notes, sources: book.list };
  }

  async function shape({ system, prompt, schema, fast = false, maxTokens = 16000 }) {
    let why = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await call({
        model: fast ? fastModel : model,
        max_tokens: maxTokens,
        system,
        messages: [{ role: 'user', content: prompt }],
        output_config: { format: { type: 'json_schema', schema } },
      });
      if (res.stop_reason === 'refusal') throw new AIError('Claude declined this one.');
      const text = res.content.filter(b => b.type === 'text').at(-1)?.text;
      if (res.stop_reason === 'end_turn' && text) {
        try { return JSON.parse(text); } catch { why = 'the reply was not valid JSON'; continue; }
      }
      why = `it stopped with ${res.stop_reason}`;
    }
    throw new AIError(`Claude’s reply could not be used: ${why}.`);
  }

  return { research, shape };
}
