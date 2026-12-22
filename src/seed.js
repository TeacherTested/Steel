// Fills an empty database with the sample edition, so a new copy has something to show.
import { readFile } from 'node:fs/promises';

export async function seedSample(store) {
  if (await store.count()) return false;
  const { editionDate, reportedAt, stories } = JSON.parse(await readFile(new URL('../data/sample-edition.json', import.meta.url), 'utf8'));
  for (const [i, s] of stories.entries()) {
    // Notes let Steel answer follow-ups to these stories without starting from nothing.
    const marks = list => list.map(n => `[${n}]`).join('');
    const lines = [`${s.summary} ${marks(s.summarySources)}`];
    const walk = list => list.forEach(q => {
      const a = q.answer;
      lines.push(`${q.text} ${a.sides ? a.sides.map(d => `${d.label}: ${d.text}`).join(' ') : a.body} ${marks(a.sources)}`);
      walk(q.followUps ?? []);
    });
    walk(s.questions);
    await store.saveStory({ ...s, notes: lines.join('\n\n'), reportedAt }, { status: 'live', editionDate, position: i });
  }
  return true;
}
