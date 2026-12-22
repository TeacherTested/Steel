// Stands in for the Claude API in tests. It replies in the API's documented
// format; `script` lets a test change any single reply.
const usage = { input_tokens: 1000, output_tokens: 200 };
const cite = (text, ...pages) => ({ type: 'text', text, citations: pages.map(([url, title]) => ({ type: 'web_search_result_location', url, title, cited_text: text.slice(0, 100), encrypted_index: 'x' })) });
export const pages = {
  ap: ['https://apnews.com/article/bill', 'Senate passes bridge bill'],
  npr: ['https://www.npr.org/bridge', 'What the bridge bill does'],
  wsj: ['https://www.wsj.com/bridge', 'Bridge bill heads to president'],
  bbc: ['https://www.bbc.com/news/bridge', 'Repairs could begin in spring'],
};

const fact = (question, extra = {}) => ({ question, kind: 'fact', answer: 'The bill pays for repairs. [1]', side_a_label: '', side_a: '', side_b_label: '', side_b: '', follow_ups: [], sources: [1], worth_asking: false, ...extra });
export const story = () => ({
  topic: 'Transportation', headline: 'Congress passes $90 billion bridge repair bill.', summary: 'The Senate passed the bill on Monday. [1] The House passed it last week.', summary_sources: [1, 2],
  questions: [
    fact('What would the bill do?', { follow_ups: ['Which bridges come first?', 'What would the bill do?'] }),
    fact('Is this a good use of money?', { kind: 'judgment', answer: '', side_a_label: 'The case for', side_a: 'Supporters say old bridges are unsafe.', side_b_label: 'The case against', side_b: 'Opponents say it adds to the debt.', sources: [2, 3] }),
    fact('Who came up with this?', { sources: [42] }), // cites a source that doesn't exist, so it must be dropped
    fact('When does work start?', { sources: [3] }),
    fact('Does the money cover tolls?', { worth_asking: true, sources: [2] }),
  ],
});

export function fakeClaude(script = {}) {
  const calls = [];
  const kindOf = p => {
    if (p.tools) return p.messages[0].content.includes('question that our notes') ? 'lookup' : p.messages[0].content.includes('most important national') ? 'scan' : 'research';
    const keys = Object.keys(p.output_config.format.schema.properties);
    return keys.includes('topics') ? 'pick' : keys.includes('headline') ? 'story' : keys.includes('problems') ? 'check' : keys.includes('decision') ? 'screen' : 'answer';
  };
  const usual = {
    scan: () => [cite('Congress passed a bridge bill.', pages.ap)],
    research: () => [{ type: 'text', text: 'Notes. ' }, cite('The Senate passed the bill Monday.', pages.ap, pages.npr), { type: 'text', text: ' ' }, cite('It costs $90 billion.', pages.wsj)],
    lookup: () => [cite('Repairs could begin in spring.', pages.bbc)],
    pick: () => ({ topics: [{ topic: 'Second story about a court ruling', rank: 2 }, { topic: 'Congress passes a bridge bill', rank: 1 }] }),
    story,
    check: () => ({ problems: [] }),
    answer: () => ({ supported: true, kind: 'fact', answer: 'The oldest ones, officials say.', side_a_label: '', side_a: '', side_b_label: '', side_b: '', follow_ups: ['How old are they?'], sources: [1] }),
    screen: () => ({ decision: 'add', match_id: null, question: 'Is the cost estimate accurate?', kind: 'fact', reason: '' }),
  };
  return {
    calls,
    messages: {
      async create(params) {
        const kind = kindOf(params);
        calls.push({ kind, params: structuredClone(params) });
        await new Promise(r => setTimeout(r, 5));
        const nth = calls.filter(c => c.kind === kind).length;
        const out = (script[kind] ?? usual[kind])(nth, params);
        if (out?.stop_reason) return { usage, ...out };
        return Array.isArray(out)
          ? { content: out, stop_reason: 'end_turn', usage: { ...usage, server_tool_use: { web_search_requests: 2 } } }
          : { content: [{ type: 'text', text: JSON.stringify(out) }], stop_reason: 'end_turn', usage };
      },
    },
  };
}
