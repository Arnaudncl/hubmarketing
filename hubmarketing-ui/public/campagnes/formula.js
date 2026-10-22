// Formules des colonnes calculées du reporting (module ES pur, sans eval).
// Syntaxe : nombres (virgule ou point), [Nom de colonne], + - * /, parenthèses, « 10 % » = 0,10.
// Exemples : [CA HT] / [Qté vendue] · [Marge HT] - [CA HT] * 5 % · ([Stock actuel] + [Qté vendue]) * [CMUP]
// Une valeur manquante (—) ou une division par zéro donne une cellule vide, jamais une erreur.

const fold = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
export const formulaName = fold;

function tokenize(text) {
  const tokens = [];
  const src = String(text ?? '');
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if ('+-*/()%'.includes(ch)) { tokens.push({ t: ch, at: i }); i++; continue; }
    if (ch === '[') {
      const end = src.indexOf(']', i + 1);
      if (end < 0) throw new Error('Crochet « ] » manquant.');
      tokens.push({ t: 'ref', v: src.slice(i + 1, end).trim(), at: i });
      i = end + 1; continue;
    }
    const m = /^\d+(?:[.,]\d+)?/.exec(src.slice(i));
    if (m) { tokens.push({ t: 'num', v: Number(m[0].replace(',', '.')), at: i }); i += m[0].length; continue; }
    throw new Error(`Caractère inattendu « ${ch} ». Utilisez des nombres, [Colonnes], + - * / et des parenthèses.`);
  }
  return tokens;
}

// resolve(nom) -> clé de colonne, ou null si inconnue.
export function compileFormula(text, resolve) {
  try {
    const tokens = tokenize(text);
    if (!tokens.length) return { error: 'Formule vide.' };
    let pos = 0;
    const peek = () => tokens[pos];
    const refs = new Set();
    const expr = () => {
      let node = term();
      while (peek() && (peek().t === '+' || peek().t === '-')) { const op = tokens[pos++].t; node = { op, a: node, b: term() }; }
      return node;
    };
    const term = () => {
      let node = factor();
      while (peek() && (peek().t === '*' || peek().t === '/')) { const op = tokens[pos++].t; node = { op, a: node, b: factor() }; }
      return node;
    };
    const factor = () => {
      const tok = tokens[pos++];
      if (!tok) throw new Error('Formule incomplète.');
      let node;
      if (tok.t === '-') node = { op: 'neg', a: factor() };
      else if (tok.t === 'num') node = { num: tok.v };
      else if (tok.t === 'ref') {
        const key = resolve(tok.v);
        if (!key) throw new Error(`Colonne inconnue : [${tok.v}].`);
        refs.add(key);
        node = { ref: key };
      } else if (tok.t === '(') {
        node = expr();
        if (peek()?.t !== ')') throw new Error('Parenthèse « ) » manquante.');
        pos++;
      } else throw new Error(`« ${tok.t} » mal placé.`);
      if (peek()?.t === '%') { pos++; node = { op: '/', a: node, b: { num: 100 } }; }
      return node;
    };
    const ast = expr();
    if (pos < tokens.length) throw new Error(`« ${tokens[pos].t === 'ref' ? `[${tokens[pos].v}]` : tokens[pos].t === 'num' ? tokens[pos].v : tokens[pos].t} » en trop.`);
    return { ast, refs: [...refs] };
  } catch (e) {
    return { error: e.message };
  }
}

// get(clé) -> nombre ou null. Résultat null si une valeur manque ou division par zéro.
export function evalFormula(ast, get) {
  const run = (n) => {
    if ('num' in n) return n.num;
    if ('ref' in n) { const v = get(n.ref); return typeof v === 'number' && Number.isFinite(v) ? v : null; }
    const a = run(n.a);
    if (a === null) return null;
    if (n.op === 'neg') return -a;
    const b = run(n.b);
    if (b === null) return null;
    if (n.op === '+') return a + b;
    if (n.op === '-') return a - b;
    if (n.op === '*') return a * b;
    return b === 0 ? null : a / b;
  };
  return ast ? run(ast) : null;
}

// Ordre de calcul des colonnes calculées qui se citent entre elles.
// deps : { clé: [clés citées] } (seules les clés présentes dans deps sont des formules).
// Renvoie { order, cyclic } : les formules prises dans une boucle (ou qui en dépendent) sont dans cyclic,
// les autres restent calculables.
export function formulaOrder(deps) {
  const order = []; const state = {}; const cyclic = new Set();
  const visit = (k) => {
    if (state[k] === 2) return !cyclic.has(k);
    if (state[k] === 1) return false;
    state[k] = 1;
    let ok = true;
    for (const d of deps[k] || []) if (d in deps && !visit(d)) ok = false;
    state[k] = 2;
    if (ok) order.push(k); else cyclic.add(k);
    return ok;
  };
  for (const k of Object.keys(deps)) visit(k);
  return { order, cyclic };
}
