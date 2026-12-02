/* Maker Place — formula engine.
   Expressions: numbers, + - * / ^, parentheses, unary minus, and measurement
   references. A reference is a name run: letters/digits/underscore/spaces with
   an optional single dot separating table title from row name, e.g.
     gap*2        Lamp dimensions.base_width        Shelf.width + 2
   Matching is case-insensitive and ignores spaces. */
(function (global) {
  'use strict';

  function normKey(s) { return String(s).replace(/\s+/g, '').toLowerCase(); }

  function isNameChar(ch) { return /[A-Za-z0-9_ .]/.test(ch); }

  function tokenize(src) {
    var tokens = [], i = 0, n = src.length;
    while (i < n) {
      var ch = src[i];
      if (ch === ' ' || ch === '\t') { i++; continue; }
      if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] || ''))) {
        var j = i, num = '';
        while (j < n && /[0-9.]/.test(src[j])) { num += src[j]; j++; }
        tokens.push({ t: 'num', v: parseFloat(num) });
        i = j; continue;
      }
      if (/[A-Za-z_]/.test(ch)) {
        var k = i, name = '';
        while (k < n && isNameChar(src[k])) { name += src[k]; k++; }
        name = name.replace(/\s+$/, '');
        tokens.push({ t: 'name', v: name });
        i = k; continue;
      }
      if ('+-*/^()'.indexOf(ch) >= 0) { tokens.push({ t: ch }); i++; continue; }
      throw new Error('Unexpected character "' + ch + '"');
    }
    return tokens;
  }

  function extractRefs(src) {
    try {
      return tokenize(src).filter(function (t) { return t.t === 'name'; })
        .map(function (t) { return t.v; });
    } catch (e) { return []; }
  }

  /* Recursive-descent evaluation. resolve(name) must return a number or
     throw an Error with .code 'unknown' | 'circular'. */
  function evaluate(src, resolve) {
    var tokens = tokenize(src), pos = 0;
    function peek() { return tokens[pos]; }
    function next() { return tokens[pos++]; }
    function parseExpr() {
      var v = parseTerm();
      while (peek() && (peek().t === '+' || peek().t === '-')) {
        var op = next().t, rhs = parseTerm();
        v = op === '+' ? v + rhs : v - rhs;
      }
      return v;
    }
    function parseTerm() {
      var v = parseFactor();
      while (peek() && (peek().t === '*' || peek().t === '/')) {
        var op = next().t, rhs = parseFactor();
        if (op === '/') {
          if (rhs === 0) { var e = new Error('Division by zero'); e.code = 'math'; throw e; }
          v = v / rhs;
        } else v = v * rhs;
      }
      return v;
    }
    function parseFactor() {
      var base = parseUnary();
      if (peek() && peek().t === '^') { next(); return Math.pow(base, parseFactor()); }
      return base;
    }
    function parseUnary() {
      if (peek() && peek().t === '-') { next(); return -parseUnary(); }
      if (peek() && peek().t === '+') { next(); return parseUnary(); }
      return parsePrimary();
    }
    function parsePrimary() {
      var tk = next();
      if (!tk) throw new Error('Unexpected end of formula');
      if (tk.t === 'num') return tk.v;
      if (tk.t === 'name') return resolve(tk.v);
      if (tk.t === '(') {
        var v = parseExpr();
        var close = next();
        if (!close || close.t !== ')') throw new Error('Missing closing parenthesis');
        return v;
      }
      throw new Error('Unexpected token "' + tk.t + '"');
    }
    var out = parseExpr();
    if (pos < tokens.length) throw new Error('Unexpected trailing input');
    if (typeof out !== 'number' || !isFinite(out)) {
      var e2 = new Error('Result is not a finite number'); e2.code = 'math'; throw e2;
    }
    return out;
  }

  /* Evaluate a measurement table.
     rows: [{name, value}] where value is a string (number or formula).
     ownTitle: this table's title (for "Used by" / self-qualified refs).
     external: function(normFullKey) -> number | undefined, for refs like
       OtherTable.row resolved against other tables.
     Returns { results: { normRowName: {value, error, refs:[rawNames] } } } */
  function evaluateTable(rows, ownTitle, external) {
    var byNorm = {};
    rows.forEach(function (r) { byNorm[normKey(r.name)] = r; });
    var results = {}, visiting = {};
    function resolveName(raw) {
      var key = normKey(raw);
      var dot = key.lastIndexOf('.');
      if (dot > 0) {
        var tablePart = key.slice(0, dot), rowPart = key.slice(dot + 1);
        if (ownTitle && tablePart === normKey(ownTitle) && byNorm[rowPart]) {
          return computeRow(byNorm[rowPart]);
        }
        if (external) {
          var v = external(key);
          if (typeof v === 'number') return v;
        }
        var e = new Error('Unknown measurement "' + raw + '"'); e.code = 'unknown'; throw e;
      }
      if (byNorm[key]) return computeRow(byNorm[key]);
      if (external) {
        var v2 = external(key);
        if (typeof v2 === 'number') return v2;
      }
      var e2 = new Error('Unknown measurement "' + raw + '"'); e2.code = 'unknown'; throw e2;
    }
    function computeRow(row) {
      var key = normKey(row.name);
      if (results[key]) {
        if (results[key].error) { var ce = new Error(results[key].error); ce.code = results[key].code || 'unknown'; throw ce; }
        return results[key].value;
      }
      if (visiting[key]) { var e = new Error('Circular reference at "' + row.name + '"'); e.code = 'circular'; throw e; }
      visiting[key] = true;
      var rawVal = String(row.value == null ? '' : row.value).trim();
      var refs = extractRefs(rawVal);
      try {
        var v;
        if (rawVal === '') throw new Error('Empty value');
        if (/^-?[0-9]*\.?[0-9]+$/.test(rawVal)) v = parseFloat(rawVal);
        else v = evaluate(rawVal, resolveName);
        results[key] = { value: v, error: null, refs: refs };
        return v;
      } catch (err) {
        results[key] = { value: null, error: err.message, code: err.code || 'syntax', refs: refs };
        throw err;
      } finally { delete visiting[key]; }
    }
    rows.forEach(function (r) {
      try { computeRow(r); } catch (e) { /* recorded in results */ }
    });
    return results;
  }

  function fmt(n) {
    if (n == null || !isFinite(n)) return '—';
    var r = Math.round(n * 10000) / 10000;
    return String(r);
  }

  global.MPFormula = {
    normKey: normKey,
    extractRefs: extractRefs,
    evaluate: evaluate,
    evaluateTable: evaluateTable,
    fmt: fmt
  };
})(typeof window !== 'undefined' ? window : globalThis);
