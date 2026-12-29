/**
 * query.js — Query qualifier parser for the codesearch theme.
 *
 * Parses an inline search string (e.g. "repo:fess lang:java parse") into
 * structured qualifiers and free-text terms, then maps them to Fess/Lucene
 * field queries.
 *
 * String form used by addQualifier / removeQualifier:
 *   "field:value" for unquoted values, "field:\"value with spaces\"" for quoted.
 *   These functions operate on FESS-mapped field names (e.g. "repository", not "repo"),
 *   matching what Fess expects in its Lucene query string.
 *
 * Design decision — the order the user typed is kept:
 *   AND / OR / && / || and parentheses bind to their neighbours, so a qualifier is rewritten
 *   where it stands. A group's parentheses are tokens of their own ("(repo:a" is "(" and
 *   "repo:a"); parentheses inside a value ("file:a(1).txt") stay with the value.
 *
 * Design decision — "or" operator handling:
 *   The literal token "or" (case-insensitive) is treated as a boolean operator
 *   and passed through as the string "OR" in the Fess query output.  It does not
 *   qualify as a key:value pair even if followed by a colon (e.g. "or:x" would
 *   be treated as an unknown qualifier and kept literally).
 *
 * Design decision — qualifier values are escaped:
 *   A value is data, not query syntax, so the Lucene characters in it are escaped
 *   ("path:src/main" is sent as `path:src\/main*`). Left bare, a "/" opens a regex and
 *   the query no longer parses; Fess then escapes the WHOLE query and the filter
 *   silently vanishes. A backslash already in the value escapes the next character
 *   (as in Lucene), so a query that was escaped once is not escaped again. "*" and "?"
 *   stay wildcards, and a range such as `content_length:[1 TO 5]` is passed as typed.
 *   Free text is not escaped: it may carry Lucene syntax on purpose ("foo*", "(a OR b)").
 */

// ---------------------------------------------------------------------------
// Qualifier map: user-typed prefix → Fess field name
// ---------------------------------------------------------------------------

export const QUALIFIER_MAP = {
  repo: 'repository',
  org: 'organization',
  path: 'path',
  file: 'filename',
  lang: 'filetype',
};

// ---------------------------------------------------------------------------
// Tokenizer helpers
// ---------------------------------------------------------------------------

/** "or" in any case (the box's own OR) and its symbol. */
const OR_RE = /^(?:or|\|\|)$/i;

/** A word or symbol that joins two clauses. A lower-case "and" is a word. */
const OPERATOR_RE = /^(?:AND|&&|\|\||[Oo][Rr])$/;

/** What opens a group at the start of a token: "(", "-(" or a field's "lang:(". */
const OPENER_RE = /^-?([A-Za-z0-9_.*/-]+:)?\(/;

/** The parentheses of `text` that have no partner in it; escaped and quoted ones do not count. */
function parenBalance(text) {
  let open = 0;
  let close = 0;
  for (const c of text.replace(/\\.|"[^"]*"?/g, '')) {
    if (c === '(') open++;
    else if (c === ')' && open) open--;
    else if (c === ')') close++;
  }
  return { open, close };
}

/**
 * Tokenize a raw query string.
 * Respects double-quoted values: `path:"src/main app"` yields one token.
 * Unbalanced quotes in key:"value form are tolerated (closing quote is optional).
 * A token is one of:
 *   - "(", "-(" or key:( opening a group, and the ")" closing it
 *   - key:[a TO b] / key:{a TO b}  (a range, spaces and all)
 *   - key:"quoted value"
 *   - key:unquoted-value
 *   - "quoted phrase", optionally followed by a ~N proximity
 *   - bare word (including operator tokens like "or")
 * Leading `-` (for negation) is kept as part of the token.
 *
 * `key:(` opens a group only when it is closed further on: "file:(1).txt" and a facet value
 * like "(draft" are values.
 *
 * @returns {Array<{text: string, depth: number, glued: boolean, tight: boolean, opens?: boolean, closes?: boolean}>}
 *   `depth` counts the groups around the token; `glued` / `tight` say that no white space
 *   stands before / after it.
 */
function tokenize(input) {
  const tokens = [];
  // Regex: optionally leading - and (, then either key:[…] | key:"…" | key:word | "…"~N | word
  const re = /(?:-?\()*-?[A-Za-z0-9_.*/-]+:[[{][^\]}]*\sTO\s[^\]}]*[\]}](?=[\s)]|$)|(?:-?\()*-?[A-Za-z0-9_.*/-]+:"[^"]*"?|(?:-?\()*-?[A-Za-z0-9_.*/-]+:[^\s"]+|-?"[^"]*"(?:~\d+)?|-?[^\s"]+/g;
  let depth = 0;
  const push = (text, start, group) => tokens.push({
    text,
    depth,
    glued: !/\s/.test(input[start - 1] ?? ' '),
    tight: !/\s/.test(input[start + text.length] ?? ' '),
    ...group,
  });

  let m;
  while ((m = re.exec(input)) !== null) {
    let text = m[0];
    let start = m.index;
    let opener;
    while ((opener = OPENER_RE.exec(text)) !== null) {
      if (opener[1] && !(parenBalance(text).open && input.includes(')', start + text.length))) break;
      push(opener[0], start, { opens: true });
      depth++;
      text = text.slice(opener[0].length);
      start += opener[0].length;
    }

    const { open, close } = parenBalance(text);
    let closers = 0;
    while (closers < Math.min(close, depth) && text.endsWith(')') && !text.endsWith('\\)')) {
      text = text.slice(0, -1);
      closers++;
    }
    if (text) push(text, start);
    for (let i = 0; i < closers; i++) {
      depth--;
      push(')', start + text.length + i, { closes: true });
    }
    depth = Math.max(0, depth + open - (close - closers));
  }
  return tokens;
}

/** Put tokens or parsed parts back together: one space apart, except inside a group's parentheses. */
function join(parts, textOf) {
  let out = '';
  let prev = null;
  for (const part of parts) {
    const glue = prev === null || (prev.opens && prev.tight) || (part.closes && part.glued);
    out += (glue ? '' : ' ') + textOf(part);
    prev = part;
  }
  return out;
}

/** True when the query holds an operator or a group, so that its words cannot be moved or replaced. */
export function hasOperators(input) {
  return tokenize(input || '').some((t) => t.opens || t.closes || OPERATOR_RE.test(t.text));
}

// ---------------------------------------------------------------------------
// parseQuery
// ---------------------------------------------------------------------------

/**
 * Parse a raw query string into structured parts.
 *
 * @param {string} input  Raw query string, e.g. "repo:fess -lang:python parse"
 * @returns {{ terms: string[], qualifiers: Array<{key: string, value: string, negate: boolean, quoted: boolean, range: boolean, optional?: boolean, excluded?: boolean}>, parts: Array<object> }}
 *   `parts` holds the terms and qualifiers in the order typed. A qualifier is `optional` when
 *   not every result has to meet it (it is one side of an OR, or inside a group), and
 *   `excluded` when it is inside a negated group.
 *
 * Tokens of the form [−]key:value are qualifiers; `quoted` says the value was typed in
 * double quotes, `range` that it is a [a TO b] / {a TO b} range (kept as typed).
 * The literal token "or" (case-insensitive) is treated as an operator and put into terms.
 * A "quoted phrase" (with its quotes, and its ~N if any) is one free term, whatever it
 * holds. A token starting with two hyphens is text, not a negation: it is a free term
 * as typed. An upper-case NOT before a token negates it as a leading `-` does, so the
 * query toFessQuery emits parses back to the same parts. Everything else is a free term.
 */
export function parseQuery(input) {
  if (!input || !input.trim()) {
    return { terms: [], qualifiers: [], parts: [] };
  }

  const tokens = tokenize(input.trim());
  const terms = [];
  const qualifiers = [];
  const parts = [];
  const negatedGroups = [];

  for (let i = 0; i < tokens.length; i++) {
    const first = i;
    let source = tokens[i];
    const raw = source.text;
    const add = (part) => parts.push({
      ...part,
      glued: tokens[first].glued,
      tight: source.tight,
      opens: source.opens,
      closes: source.closes,
    });
    const addTerm = (term) => {
      terms.push(term);
      add({ term });
    };
    // "--verbose" is what the user is looking for, not a negated "-verbose".
    if (raw.startsWith('--')) {
      addTerm(raw);
      continue;
    }

    // "NOT x" is how toFessQuery writes "-x", and what the box holds after a search: read it
    // back as "-x". A NOT with nothing to negate, or before a "-" token, stays a word.
    let negate;
    let token;
    if (raw === 'NOT' && i + 1 < tokens.length && !tokens[i + 1].text.startsWith('-')) {
      negate = true;
      source = tokens[++i];
      token = source.text;
    } else {
      negate = raw.startsWith('-');
      token = negate ? raw.slice(1) : raw;
    }

    if (source.opens) {
      negatedGroups.push(negate || negatedGroups.at(-1) === true);
      const field = token.slice(0, -2);
      const mapped = Object.hasOwn(QUALIFIER_MAP, field) ? QUALIFIER_MAP[field] : field;
      addTerm(`${negate ? '-' : ''}${field ? `${mapped}:` : ''}(`);
      continue;
    }
    if (source.closes) negatedGroups.pop();

    // A phrase is one term even when it holds a colon ("case x: break").
    if (token.startsWith('"')) {
      if (!token.startsWith('""')) {
        addTerm(negate ? `-${token}` : token);
      }
      continue;
    }

    // Check for key:value form
    const colonIdx = token.indexOf(':');
    if (colonIdx > 0) {
      const key = token.slice(0, colonIdx);
      let value = token.slice(colonIdx + 1);

      // Strip surrounding quotes from value if present (balanced or leading-only for unbalanced)
      const quoted = value.startsWith('"');
      if (quoted && value.endsWith('"') && value.length > 1) {
        value = value.slice(1, -1);
      } else if (quoted) {
        // Unbalanced quote: strip the leading quote only
        value = value.slice(1);
      }

      const qualifier = { key, value, negate, quoted, range: !quoted && RANGE_RE.test(value) };
      const beside = [tokens[first - 1], tokens[i + 1]];
      if (source.depth > 0 || beside.some((t) => t && OR_RE.test(t.text))) qualifier.optional = true;
      if (negatedGroups.at(-1)) qualifier.excluded = true;
      qualifiers.push(qualifier);
      add({ qualifier });
    } else {
      // Bare word or operator
      addTerm(negate ? `-${token}` : token);
    }
  }

  return { terms, qualifiers, parts };
}

// ---------------------------------------------------------------------------
// toFessQuery
// ---------------------------------------------------------------------------

/**
 * Convert a parsed query object to a Fess/Lucene query string, clause by clause in the
 * order typed.
 *
 * - Known qualifiers (in QUALIFIER_MAP) are mapped: repo → repository, etc.
 * - Unknown qualifiers are kept as literal key:value Lucene field queries.
 * - Qualifier values are escaped (see qualifierToFess).
 * - Negated qualifiers → "NOT field:value".
 * - Negated free terms → "NOT word".
 * - A term of two or more leading hyphens is text → a "quoted" phrase.
 * - The operator term "or" (any case) → "OR".
 * - Values containing spaces are double-quoted.
 *
 * @param {{ parts: Array<object> }} parsed  what parseQuery returned
 * @returns {string}
 */
export function toFessQuery(parsed) {
  return join(parsed.parts, (part) => (part.qualifier ? qualifierToFess(part.qualifier) : termToFess(part.term)));
}

/** One free term, operator or parenthesis as Fess is sent it. */
function termToFess(term) {
  if (term.startsWith('--')) return `"${escapeQuoted(term)}"`;
  // Negated terms are stored with a leading '-'
  if (term.startsWith('-')) return `NOT ${term.slice(1)}`;
  return term.toLowerCase() === 'or' ? 'OR' : term;
}

/**
 * One parsed qualifier as the clause Fess is sent.
 *
 * - A range is passed as typed.
 * - A value with white space is quoted, as is a quoted `path` value: quotes make it exact.
 * - Any other value is escaped (see escapeValue).
 * - An unquoted `path` value without a wildcard is a prefix, so `path:src/main` finds
 *   every file under src/main: `*` is appended. A wildcard the user typed is kept as typed.
 *
 * @param {{key: string, value: string, negate: boolean, quoted: boolean, range: boolean}} qualifier
 * @returns {string}
 */
export function qualifierToFess({ key, value, negate, quoted, range }) {
  const field = escapeValue(Object.hasOwn(QUALIFIER_MAP, key) ? QUALIFIER_MAP[key] : key);
  let clause;
  if (range) {
    clause = `${field}:${value}`;
  } else if (/\s/.test(value) || (quoted && field === 'path')) {
    clause = `${field}:"${escapeQuoted(value)}"`;
  } else {
    // Fess escapes "/" and ":" in a bare site: value itself, and the advanced search reads
    // the value back from the query, so for site: those two are left as typed
    const escaped = field === 'site' ? escapeValue(value).replace(/\\(.)/g, (m, c) => (c === '/' || c === ':' ? c : m)) : escapeValue(value);
    const prefix = field === 'path' && escaped !== '' && !HAS_WILDCARD_RE.test(escaped);
    clause = `${field}:${escaped}${prefix ? '*' : ''}`;
  }
  return negate ? `NOT ${clause}` : clause;
}

/**
 * One parsed qualifier as it is typed in the box: `[-]key:value`, quoted when the value
 * was or must be. A range is not quoted.
 */
export function qualifierText({ key, value, negate, quoted, range }) {
  const text = !range && (quoted || value.includes(' ')) ? `"${value}"` : value;
  return `${negate ? '-' : ''}${key}:${text}`;
}

// ---------------------------------------------------------------------------
// addQualifier
// ---------------------------------------------------------------------------

/**
 * Append a Fess-mapped qualifier to the raw input string.
 *
 * Operates on the FESS field name (e.g. "repository"), NOT the user-typed
 * prefix ("repo").  Deduplicates: if the exact "field:value" token already
 * appears in the string, the input is returned unchanged.
 *
 * A query with an OR outside any group is put in parentheses first: the filter is to
 * constrain all of it, and "a OR b filter" would make a and b optional instead.
 *
 * @param {string} input       Raw query string (may already contain qualifiers)
 * @param {string} mappedField Fess field name, e.g. "repository"
 * @param {string} value       Field value
 * @returns {string}
 */
export function addQualifier(input, mappedField, value) {
  const quotedValue = value.includes(' ') ? `"${value}"` : value;
  const token = `${mappedField}:${quotedValue}`;

  // Remove any existing negated form to avoid contradictory tokens like
  // `-repository:fess repository:fess`.
  let base = input ? input.trim() : '';
  base = dropClauses(base, (text, afterNot) => text === (afterNot ? token : `-${token}`));

  if (tokenize(base).some((t) => t.depth === 0 && OR_RE.test(t.text))) {
    return `(${base}) ${token}`;
  }

  // Deduplicate: check whether the positive token already exists
  if (_containsToken(base, token)) {
    return base;
  }

  return base ? `${base} ${token}` : token;
}

// ---------------------------------------------------------------------------
// removeQualifier
// ---------------------------------------------------------------------------

/**
 * Remove an existing "field:value" (or negated "-field:value" / "NOT field:value")
 * token from the raw input string.  Collapses extra whitespace in the result, and
 * takes out the operator or the empty group the token leaves behind.
 * A value without spaces is also removed when it was typed in quotes
 * (`path:"src/main"`), which is how an exact `path:` value is written.
 *
 * @param {string} input       Raw query string
 * @param {string} mappedField Fess field name, e.g. "repository"
 * @param {string} value       Field value
 * @returns {string}
 */
export function removeQualifier(input, mappedField, value) {
  if (!input) return '';

  const quotedToken = `${mappedField}:"${value}"`;
  const targets = value.includes(' ') ? [quotedToken] : [`${mappedField}:${value}`, quotedToken];
  return dropClauses(input, (text, afterNot) => targets.includes(afterNot ? text : text.replace(/^-/, '')));
}

/**
 * The query without the tokens `isTarget` picks. A NOT goes with its target: removing the
 * token alone would leave a bare NOT, which negates whatever follows or makes the query
 * invalid. The same holds for an AND / OR and for a group's parentheses (see tidy).
 */
function dropClauses(input, isTarget) {
  const tokens = tokenize(input);
  let removed = false;
  for (let i = 0; i < tokens.length; i++) {
    const negated = tokens[i].text === 'NOT' && tokens[i + 1] !== undefined && isTarget(tokens[i + 1].text, true);
    if (negated || isTarget(tokens[i].text, false)) {
      tokens.splice(i--, negated ? 2 : 1);
      removed = true;
    }
  }
  if (!removed) return input.replace(/\s+/g, ' ').trim();
  tidy(tokens);
  return join(tokens, (t) => t.text);
}

/** Take out empty groups, and the operators and NOTs that have lost an operand. */
function tidy(tokens) {
  for (let i = 0; i < tokens.length; i++) {
    const { text, opens } = tokens[i];
    const prev = tokens[i - 1];
    const next = tokens[i + 1];
    const noLeft = !prev || prev.opens || OPERATOR_RE.test(prev.text);
    const noRight = !next || next.closes;

    if (opens && next?.closes) {
      tokens.splice(i, 2);
    } else if ((OPERATOR_RE.test(text) && (noLeft || noRight))
        || (text === 'NOT' && (noRight || OPERATOR_RE.test(next.text)))) {
      tokens.splice(i, 1);
    } else {
      continue;
    }
    i = -1; // start over: taking one out can strand its neighbour
  }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** A range value: [a TO b], {a TO b} or a mix of the two. */
const RANGE_RE = /^[[{][^\]}]*\sTO\s[^\]}]*[\]}]$/;

/** An unescaped * or ? in an escaped value: pairs `\x` and plain characters, then the wildcard. */
const HAS_WILDCARD_RE = /^(?:[^\\*?]|\\[^])*[*?]/;

/**
 * Escape the characters of a value that the Lucene classic parser reads as syntax.
 *
 * - `/ : ( ) [ ] { } ^ ~ ! "` are escaped wherever they are, `+` and `-` only at the
 *   start (inside a term they are plain, so `fess-crawler` is left alone), `&&` and `||`.
 * - `*` and `?` stay: they are the wildcards the user typed.
 * - A backslash and the character after it are one escape already, and are kept; a lone
 *   trailing backslash is doubled. So an escaped value is not escaped again.
 */
function escapeValue(value) {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === '\\') {
      out += i + 1 < value.length ? c + value[++i] : '\\\\';
    } else if ('/:()[]{}^~!"'.includes(c) || (i === 0 && (c === '+' || c === '-'))) {
      out += '\\' + c;
    } else if ((c === '&' || c === '|') && value[i + 1] === c) {
      out += '\\' + c + '\\' + c;
      i++;
    } else {
      out += c;
    }
  }
  return out;
}

/** Escape the text of a "quoted" phrase: only a backslash and the quote itself can matter there. */
function escapeQuoted(value) {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === '\\') {
      out += i + 1 < value.length ? c + value[++i] : '\\\\';
    } else {
      out += c === '"' ? '\\"' : c;
    }
  }
  return out;
}

/** Return true if the exact token appears as a standalone word in str. */
function _containsToken(str, token) {
  if (!str) return false;
  // Simple whole-word check using a boundary pattern
  const escaped = _reEscape(token);
  return new RegExp(`(?:^|\\s)${escaped}(?:\\s|$)`).test(str);
}

/** Escape a string for use inside a RegExp. */
function _reEscape(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
