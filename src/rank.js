// The order questions appear in.
//
// Raw tap counts would lock in whatever started on top, so questions are ranked by
// how often they get tapped when someone sees them. Each one starts with the
// equivalent of 20 made-up views that keep it near where the editor put it, so the
// order holds steady at first and real readers take over as their numbers grow.
const START_VIEWS = 20;
const startRate = position => Math.max(0.15, 0.4 - 0.06 * position);
export const score = q => (q.taps + START_VIEWS * startRate(q.position)) / (q.views + START_VIEWS);

const NEW_VIEWS = 30; // a reader's question counts as new until this many people have seen it

export function arrange(questions) {
  const ranked = questions.filter(q => !q.pinned)
    .sort((a, b) => score(b) - score(a) || a.position - b.position || a.id - b.id);
  const top = ranked.slice(0, 2);
  const rest = ranked.slice(2);

  // Two more places are held open: one for the question worth asking, and one for
  // a new reader question, so it gets seen before it has any taps.
  const pinned = questions.filter(q => q.pinned);
  const fresh = rest.find(q => q.origin === 'reader' && q.views < NEW_VIEWS);
  return {
    top: [...top, ...pinned, ...(fresh ? [fresh] : [])],
    more: rest.filter(q => q !== fresh),
  };
}
