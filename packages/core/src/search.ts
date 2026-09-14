/**
 * Typo-tolerant product search shared by the apps: the cashier types part of
 * a name ("galetitas", "1kg yerba", "cocacola") and gets the matching catalog
 * rows ranked, with tolerance for missing accents, one or two typos per word,
 * words in any order, prefixes while typing and missing spaces.
 *
 * Everything runs in memory over the catalog the apps already hold, so there
 * is no index to keep in sync and no network on the search path. The
 * matching ideas follow uFuzzy (Leon Sorokin, MIT) — per-term substring
 * matching with a single-error mode and ranking by match position — but the
 * code is a from-scratch TypeScript implementation so every rule and weight
 * below can be tuned for Spanish product names.
 *
 * Browser-safe and Convex-safe by design: this module backs the
 * `@arca-sdk/core/search` subpath export and must never import Node-only
 * modules.
 */

/** How a query term matched an item, best first. */
export type MatchKind =
  | "exact" // the term is a whole word: "yerba" in "Yerba mate 1kg"
  | "prefix" // the term starts a word: "lech" in "Leche entera 1L"
  | "infix" // the term is inside a word: "cola" in "Coca-Cola 1.5L"
  | "fuzzy" // the term matches a word with edits: "galetitas" ~ "galletitas"
  | "compact"; // the term spans word boundaries: "cocacola" in "Coca-Cola"

/**
 * Every knob of the matcher in one place. Weights rank the kinds of match
 * against each other; the rest decides when a looser match is even tried.
 */
export interface SearchTuning {
  /** Score per matched term, by kind, before any error penalty. */
  weights: Record<MatchKind, number>;
  /** Taken off a fuzzy or compact term score per edit beyond the first. */
  errorPenalty: number;
  /**
   * How many edits (insert, delete, substitute, swap two adjacent letters) a
   * term may need to match a word, by the term's length: `[minLength, edits]`
   * pairs, the longest applicable wins. Short terms get none so "pan" never
   * matches "pañales".
   */
  typoBudget: readonly (readonly [minLength: number, edits: number])[];
  /** Terms shorter than this only match at the start of a word. */
  minInfixLength: number;
  /**
   * Terms at least this long may match the words run together with edits
   * ("cocakola" ~ "cocacola"). Shorter ones only match run-together words
   * exactly: across a word boundary a single edit lands on chance
   * ("pañal" is one swap from "Pan lactal").
   */
  minCompactFuzzyLength: number;
  /**
   * Numeric queries at least this long also match the start of a product
   * code, so typing the first digits of a barcode narrows the list.
   */
  minCodePrefixLength: number;
  /** Score of a query equal to the whole product code; ranks above any name. */
  codeExactScore: number;
  /** Score of a query that starts a product code. */
  codePrefixScore: number;
}

export const DEFAULT_SEARCH_TUNING: SearchTuning = {
  weights: { exact: 1, prefix: 0.9, infix: 0.6, fuzzy: 0.7, compact: 0.5 },
  errorPenalty: 0.15,
  // Meilisearch's defaults. Four-letter words are too short to fuzz: "coca"
  // would reach "cola" and "cocido" with a single substitution.
  typoBudget: [
    [5, 1],
    [9, 2],
  ],
  minInfixLength: 3,
  minCompactFuzzyLength: 8,
  minCodePrefixLength: 3,
  codeExactScore: 2,
  codePrefixScore: 1.5,
};

export interface SearchIndexOptions<T> {
  /**
   * The text a term can match: the name, optionally followed by aliases or
   * other words the customer might use ("coca" for "Gaseosa cola").
   */
  text: (item: T) => string | readonly string[];
  /**
   * A product code (barcode, SKU). A query equal to the whole code, after
   * the same folding as names ("AB-123" = "ab 123"), hits it; an all-digit
   * query also narrows to the codes starting with those digits.
   */
  code?: (item: T) => string | undefined;
  tuning?: Partial<SearchTuning>;
}

export interface SearchHit<T> {
  item: T;
  /** Average per-term score (0–1 for names, above 1 for code matches). */
  score: number;
}

export interface SearchIndex<T> {
  /**
   * Items matching every term of the query, best first. An empty or
   * separator-only query matches nothing: callers decide what an empty
   * filter shows.
   */
  search(query: string, limit?: number): T[];
  /** Like `search`, with the score behind each result. */
  searchWithScores(query: string, limit?: number): SearchHit<T>[];
}

/**
 * Folds text the way both the catalog and the query are compared: accents
 * and ñ dropped (NFD strips the combining marks), lowercased, punctuation
 * turned into spaces except inside numbers ("2.25" → "225", so "2,25" and
 * "225" find the same bottle), whitespace collapsed.
 */
export function normalizeSearchText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/(?<=\d)[.,](?=\d)/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Normalized words of a text, empty for separator-only input. */
export function searchTerms(text: string): string[] {
  const normalized = normalizeSearchText(text);
  return normalized === "" ? [] : normalized.split(" ");
}

interface IndexedItem<T> {
  item: T;
  /** Normalized words of the name and aliases, in order. */
  tokens: string[];
  /** The words joined with no separator, for queries missing a space. */
  compact: string;
  code: string | undefined;
}

interface TermMatch {
  kind: MatchKind;
  /** Index of the word matched (the compact string counts as the last). */
  token: number;
  /** Edits needed; 0 unless fuzzy. */
  errors: number;
}

export function createSearchIndex<T>(
  items: readonly T[],
  options: SearchIndexOptions<T>,
): SearchIndex<T> {
  const tuning: SearchTuning = { ...DEFAULT_SEARCH_TUNING, ...options.tuning };
  const indexed: IndexedItem<T>[] = items.map((item) => {
    const text = options.text(item);
    const tokens = (typeof text === "string" ? [text] : text).flatMap(
      searchTerms,
    );
    const rawCode = options.code?.(item);
    return {
      item,
      tokens,
      compact: tokens.join(""),
      code: rawCode === undefined ? undefined : normalizeSearchText(rawCode),
    };
  });

  function searchWithScores(query: string, limit = Infinity): SearchHit<T>[] {
    const terms = searchTerms(query);
    if (terms.length === 0) return [];
    const normalizedQuery = terms.join(" ");
    // Any query equal to a whole code hits it; only an all-digit query also
    // narrows by leading digits, the way a cashier types a barcode.
    const isDigitsQuery =
      terms.length === 1 && /^\d+$/.test(normalizedQuery);
    const prefilters = new Map(
      terms.map((term) => [term, fuzzyPrefilter(term, typoBudget(term, tuning))]),
    );

    const scored: ScoredEntry<T>[] = [];

    for (const entry of indexed) {
      if (entry.code !== undefined) {
        if (entry.code === normalizedQuery) {
          scored.push(scoredEntry(entry, tuning.codeExactScore, 0, true, true));
          continue;
        }
        if (
          isDigitsQuery &&
          normalizedQuery.length >= tuning.minCodePrefixLength &&
          entry.code.startsWith(normalizedQuery)
        ) {
          scored.push(
            scoredEntry(entry, tuning.codePrefixScore, 0, true, true),
          );
          continue;
        }
      }

      let total = 0;
      let firstToken = -1;
      let lastToken = -1;
      let inOrder = true;
      let matchedAll = true;
      for (const term of terms) {
        const match = matchTerm(term, entry, tuning, prefilters.get(term)!);
        if (!match) {
          matchedAll = false;
          break;
        }
        total += termScore(match, tuning);
        if (firstToken === -1) firstToken = match.token;
        if (match.token < lastToken) inOrder = false;
        lastToken = match.token;
      }
      if (!matchedAll) continue;
      scored.push(
        scoredEntry(entry, total / terms.length, firstToken, inOrder),
      );
    }

    // Ties: terms found in the typed order, then the earlier the first term
    // appears in the name, then the shorter name; code hits list by code.
    scored.sort(
      (a, b) =>
        b.hit.score - a.hit.score ||
        Number(b.inOrder) - Number(a.inOrder) ||
        a.firstToken - b.firstToken ||
        (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0) ||
        a.length - b.length,
    );
    return (limit === Infinity ? scored : scored.slice(0, limit)).map(
      (entry) => entry.hit,
    );
  }

  return {
    searchWithScores,
    search: (query, limit) =>
      searchWithScores(query, limit).map((hit) => hit.item),
  };
}

interface ScoredEntry<T> {
  hit: SearchHit<T>;
  firstToken: number;
  inOrder: boolean;
  /** The code for code hits (so they list in code order), else empty. */
  sortKey: string;
  length: number;
}

function scoredEntry<T>(
  entry: IndexedItem<T>,
  score: number,
  firstToken: number,
  inOrder: boolean,
  byCode = false,
): ScoredEntry<T> {
  return {
    hit: { item: entry.item, score },
    firstToken,
    inOrder,
    sortKey: byCode ? (entry.code ?? "") : "",
    length: entry.compact.length,
  };
}

function termScore(match: TermMatch, tuning: SearchTuning): number {
  const penalty = Math.max(0, match.errors - 1) * tuning.errorPenalty;
  return tuning.weights[match.kind] - penalty;
}

/** Edits allowed for a term of this length under the tuning. */
function typoBudget(term: string, tuning: SearchTuning): number {
  let budget = 0;
  for (const [minLength, edits] of tuning.typoBudget) {
    if (term.length >= minLength) budget = edits;
  }
  return budget;
}

/**
 * The best way one query term matches an item, or undefined. Whole-word and
 * prefix matches are tried on every word before any looser kind, so a word
 * that starts with the term always beats a word that merely contains it.
 */
function matchTerm<T>(
  term: string,
  entry: IndexedItem<T>,
  tuning: SearchTuning,
  prefilter: FuzzyPrefilter,
): TermMatch | undefined {
  const { tokens } = entry;
  let prefix: TermMatch | undefined;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token === term) return { kind: "exact", token: i, errors: 0 };
    if (prefix === undefined && token.startsWith(term)) {
      prefix = { kind: "prefix", token: i, errors: 0 };
    }
  }
  if (prefix) return prefix;

  if (term.length >= tuning.minInfixLength) {
    const i = tokens.findIndex((token) => token.includes(term));
    if (i !== -1) return { kind: "infix", token: i, errors: 0 };
  }

  // Every looser kind needs edits, and the bigram bound tells cheaply
  // whether any alignment within the budget is possible before trying them.
  const budget = typoBudget(term, tuning);
  const canFuzz = budget > 0 && passesPrefilter(prefilter, entry.compact);
  if (canFuzz) {
    let best: TermMatch | undefined;
    for (let i = 0; i < tokens.length; i++) {
      const errors = approximateSubstringEdits(term, tokens[i]!, budget);
      if (errors !== -1 && (best === undefined || errors < best.errors)) {
        best = { kind: "fuzzy", token: i, errors };
        if (errors === 1) break;
      }
    }
    if (best) return best;
  }

  // "cocacola" against "Coca-Cola": the term spans a word boundary. Only
  // worth trying past the infix length, and never for a single word.
  if (tokens.length > 1 && term.length >= tuning.minInfixLength) {
    const compactToken = tokens.length;
    if (entry.compact.includes(term)) {
      return { kind: "compact", token: compactToken, errors: 0 };
    }
    if (canFuzz && term.length >= tuning.minCompactFuzzyLength) {
      const errors = approximateSubstringEdits(term, entry.compact, budget);
      if (errors !== -1) {
        return { kind: "compact", token: compactToken, errors };
      }
    }
  }
  return undefined;
}

export interface FuzzyPrefilter {
  /** The distinct letter pairs of the term, in order. */
  bigrams: readonly string[];
  /** How many of them any text within the edit budget must contain. */
  minShared: number;
}

/**
 * Ukkonen's q-gram bound (q = 2) as a cheap necessary condition for fuzzy
 * matching: an insertion, deletion or substitution disturbs at most two
 * letter pairs of the term and an adjacent swap at most three, so a text
 * within `budget` edits still contains all but 3·budget of the term's pairs.
 * Counting pairs anywhere in the text only over-approximates, which keeps
 * the bound safe. With no budget the fuzzy kinds are skipped anyway.
 */
export function fuzzyPrefilter(term: string, budget: number): FuzzyPrefilter {
  if (budget === 0 || term.length < 2) return { bigrams: [], minShared: 0 };
  const bigrams: string[] = [];
  for (let i = 0; i + 1 < term.length; i++) {
    const pair = term.slice(i, i + 2);
    if (!bigrams.includes(pair)) bigrams.push(pair);
  }
  return {
    bigrams,
    minShared: Math.max(1, bigrams.length - 3 * budget),
  };
}

export function passesPrefilter(
  prefilter: FuzzyPrefilter,
  text: string,
): boolean {
  let shared = 0;
  for (const pair of prefilter.bigrams) {
    if (text.includes(pair) && ++shared >= prefilter.minShared) return true;
  }
  return shared >= prefilter.minShared;
}

/**
 * Fewest edits (insert, delete, substitute, adjacent swap) that make `term`
 * a prefix of some suffix of `text`, i.e. an approximate substring match, or
 * -1 when more than `budget` would be needed. Alignments that start at the
 * beginning of `text` are tried first, so a typo'd prefix wins ties.
 */
export function approximateSubstringEdits(
  term: string,
  text: string,
  budget: number,
): number {
  if (term.length - text.length > budget) return -1;
  let best = -1;
  const lastStart = text.length - term.length + budget;
  for (let start = 0; start <= Math.max(0, lastStart); start++) {
    const errors = editsFrom(term, 0, text, start, budget);
    if (errors !== -1 && (best === -1 || errors < best)) {
      best = errors;
      if (best === 0) break;
    }
  }
  return best;
}

/**
 * Edits to match `term[ti..]` against a prefix of `text[hi..]` within
 * `budget`, or -1. Equal leading characters are consumed greedily, which
 * never costs optimality for edit distance; the branches only open on a
 * mismatch and the budget is at most two, so the recursion stays tiny.
 */
function editsFrom(
  term: string,
  ti: number,
  text: string,
  hi: number,
  budget: number,
): number {
  while (ti < term.length && hi < text.length && term[ti] === text[hi]) {
    ti++;
    hi++;
  }
  if (ti === term.length) return 0;
  const remaining = term.length - ti;
  if (hi === text.length) return remaining <= budget ? remaining : -1;
  if (budget === 0) return -1;

  // Substitution, then the term has an extra letter, then a missing one,
  // then two adjacent letters swapped ("fidoes" for "fideos").
  let best = editsFrom(term, ti + 1, text, hi + 1, budget - 1);
  best = fewer(best, editsFrom(term, ti + 1, text, hi, budget - 1));
  best = fewer(best, editsFrom(term, ti, text, hi + 1, budget - 1));
  if (
    ti + 1 < term.length &&
    hi + 1 < text.length &&
    term[ti] === text[hi + 1] &&
    term[ti + 1] === text[hi]
  ) {
    best = fewer(best, editsFrom(term, ti + 2, text, hi + 2, budget - 1));
  }
  return best === -1 ? -1 : best + 1;
}

/** The smaller of two edit counts where -1 means "no match". */
function fewer(a: number, b: number): number {
  if (a === -1) return b;
  if (b === -1) return a;
  return a < b ? a : b;
}
