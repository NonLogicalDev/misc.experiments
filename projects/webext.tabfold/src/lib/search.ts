import type {Group, SavedTab} from './core.ts';

function normalize(text: string) {
  return text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
}

type Term = {field: 'title' | 'url' | 'any'; value: string; fuzzy: boolean};
type Document = {title: string; url: string; words: string[]};

function cutoff(value: string) {
  const parts = /^(\d{4})([/-])(\d{2})\2(\d{2})$/.exec(value);
  if (parts) {
    const year = Number(parts[1]), month = Number(parts[3])-1, day = Number(parts[4]);
    const date = new Date(0);
    date.setFullYear(year,month,day);
    date.setHours(0,0,0,0);
    if (year > 0 && date.getFullYear() === year && date.getMonth() === month && date.getDate() === day) {
      return +date;
    }
  }
  throw new SyntaxError('Use a valid date such as before:2026/02/23.');
}

function parse(query: string) {
  let before = Infinity;
  const terms: Term[] = [];
  // Only recognized prefixes are operators. Pasted URLs keep their scheme.
  const token = /(?:(title|url|before):\s*)?(?:"((?:[^"\\]|\\.)*)"|([^"\s][^\s]*))(?=\s|$)/iy;
  const input = query.trim();
  let afterAnd = false;
  let cursor = 0;
  while (cursor < input.length) {
    token.lastIndex = cursor;
    const match = token.exec(input);
    if (!match) throw new SyntaxError('Close the quoted phrase and separate terms with spaces.');
    cursor = token.lastIndex;
    while (/\s/.test(input.charAt(cursor))) cursor++;
    const [,prefix,phrase,word] = match;
    if (!prefix && word === 'AND') {
      if ((!terms.length && before === Infinity) || afterAnd) throw new SyntaxError('Add a condition before AND.');
      afterAnd = true;
      continue;
    }
    afterAnd = false;
    if (!prefix && /^(title|url|before):/i.test(word ?? '')) {
      throw new SyntaxError('Enter a value after the field name and close any quotes.');
    }
    const value = phrase !== undefined ? phrase.replace(/\\(["\\])/g,'$1') : word;
    if (!value.trim()) throw new SyntaxError('Enter a nonempty search phrase.');
    const field = prefix?.toLowerCase();
    if (field === 'before') {
      before = Math.min(before, cutoff(value));
    } else {
      terms.push({
        field: field === 'title' || field === 'url' ? field : 'any',
        value: normalize(value),
        fuzzy: !prefix && phrase === undefined && /^\p{L}{3,64}$/u.test(value)
      });
    }
  }
  if (afterAnd) throw new SyntaxError('Add another condition after AND.');
  return {terms,before};
}

function words(text: string) {
  return text.match(/[\p{L}\p{N}]+/gu) ?? [];
}

const index = new WeakMap<SavedTab,Document>();
function searchable(tab: SavedTab) {
  let doc = index.get(tab);
  if (!doc) {
    const title = normalize(tab.title);
    let url = normalize(tab.url);
    // Retain the original for literal encoded paths and malformed escapes.
    try {
      const decoded = normalize(decodeURIComponent(tab.url.replaceAll('+',' ')));
      if (decoded !== url) url += '\n' + decoded;
    } catch { /* Keep the raw URL. */ }
    doc = {title,url,words:words(title+' '+url)};
    index.set(tab,doc);
  }
  return doc;
}

// Test a single insertion, deletion, substitution or adjacent transposition.
function oneEdit(a: string, b: string) {
  if (Math.abs(a.length-b.length) > 1) return false;
  if (a.length > b.length) return oneEdit(b,a);
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length !== b.length) return a.slice(i) === b.slice(i+1);
  return a.slice(i+1) === b.slice(i+1) ||
    (a[i] === b[i+1] && a[i+1] === b[i] && a.slice(i+2) === b.slice(i+2));
}

function fuzzyScore(term: string, candidates: string[]) {
  let best = 0;
  for (const word of candidates) {
    if (term.length >= 4 && oneEdit(term,word)) return 4;
    // Keep abbreviations within a word. Avoid accidental matches across long URLs.
    if (word[0] !== term[0] || word.length < term.length) continue;
    let matched = 1;
    for (let i = 1; i < Math.min(word.length,term.length*3); i++) {
      if (word[i] === term[matched] && ++matched === term.length) {
        best = Math.max(best,3*term.length/(i+1));
        break;
      }
    }
  }
  return best;
}

function score(term: Term, doc: Document, groupName: string, groupWords: string[]) {
  if (term.field === 'title') return doc.title.includes(term.value) ? 10 : 0;
  if (term.field === 'url') return doc.url.includes(term.value) ? 8 : 0;
  if (doc.title.includes(term.value)) return 10;
  if (doc.url.includes(term.value)) return 8;
  if (groupName.includes(term.value)) return 6;
  if (!term.fuzzy) return 0;
  return Math.max(fuzzyScore(term.value, doc.words),fuzzyScore(term.value, groupWords));
}

export function searchTabs(groups: Group[], query: string) {
  const {terms,before} = parse(query);
  const matches = new Map<Group,SavedTab[]>();
  for (const g of groups) {
    if (g.created >= before) continue;
    if (!terms.length) {
      matches.set(g,g.tabs);
      continue;
    }
    const name = normalize(g.name);
    const groupWords = words(name);
    const ranked: {tab: SavedTab; rank: number}[] = [];
    for (const tab of g.tabs) {
      const doc = searchable(tab);
      let rank = 0;
      for (const term of terms) {
        const points = score(term,doc,name,groupWords);
        if (!points) { rank = 0; break; }
        rank += points;
      }
      if (rank) ranked.push({tab,rank});
    }
    if (ranked.length) matches.set(g,ranked.sort((a,b) => b.rank-a.rank).map(hit => hit.tab));
  }
  return matches;
}
