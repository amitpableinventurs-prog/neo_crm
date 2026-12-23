/**
 * Server-side payload validation for the document API (/api/db).
 *
 * The entity validators (isValidLead, isValidCompany, ...) are read straight from
 * firestore.rules and evaluated here, so the field rules the app was designed against stay the
 * single source of truth. Only the small expression subset those validators use is supported:
 * literals, lists, member access, indexing, calls to other rule functions, the methods
 * keys/hasAll/hasOnly/hasAny/size/matches/lower/upper, `is <type>`, `in`, comparisons,
 * `!`, `&&`, `||` and `?:`.
 *
 * On top of the rule validators every write also gets structural checks that protect the
 * storage encoding: no `$`-prefixed or dotted keys, no reserved `_id/_parent/_v` fields, bounded nesting
 * and document size.
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { automationRuleProblem } from '../../src/lib/automationEngine.ts';

// ---------------------------------------------------------------------------
// Tokenizer and parser
// ---------------------------------------------------------------------------

type Token =
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'id'; v: string }
  | { t: 'op'; v: string }
  | { t: 'eof' };

const OPERATORS = ['&&', '||', '==', '!=', '<=', '>=', '<', '>', '!', '(', ')', '[', ']', ',', '.', '?', ':', '+', '-', '*', '/', '%'];

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i += 1; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i += 1; continue; }
    if (/[0-9]/.test(c)) {
      const m = /^[0-9]+(\.[0-9]+)?/.exec(src.slice(i))!;
      out.push({ t: 'num', v: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
      out.push({ t: 'id', v: m[0] });
      i += m[0].length;
      continue;
    }
    if (c === "'" || c === '"') {
      let s = '';
      i += 1;
      while (i < src.length && src[i] !== c) {
        if (src[i] === '\\' && i + 1 < src.length) {
          const n = src[i + 1];
          s += n === 'n' ? '\n' : n === 't' ? '\t' : n;
          i += 2;
        } else {
          s += src[i];
          i += 1;
        }
      }
      if (src[i] !== c) throw new Error('Unterminated string in rules.');
      i += 1;
      out.push({ t: 'str', v: s });
      continue;
    }
    const op = OPERATORS.find((o) => src.startsWith(o, i));
    if (!op) throw new Error(`Unexpected character "${c}" in rules.`);
    out.push({ t: 'op', v: op });
    i += op.length;
  }
  out.push({ t: 'eof' });
  return out;
}

export type Expr =
  | { k: 'lit'; v: unknown }
  | { k: 'list'; items: Expr[] }
  | { k: 'var'; name: string }
  | { k: 'member'; obj: Expr; name: string }
  | { k: 'index'; obj: Expr; index: Expr }
  | { k: 'call'; fn: string; args: Expr[] }
  | { k: 'method'; obj: Expr; name: string; args: Expr[] }
  | { k: 'unary'; op: string; arg: Expr }
  | { k: 'binary'; op: string; left: Expr; right: Expr }
  | { k: 'is'; arg: Expr; type: string }
  | { k: 'cond'; test: Expr; then: Expr; else: Expr };

class Parser {
  private p = 0;
  private readonly toks: Token[];
  constructor(toks: Token[]) {
    this.toks = toks;
  }

  private peek(): Token { return this.toks[this.p]; }
  private isOp(v: string): boolean { const t = this.peek(); return t.t === 'op' && t.v === v; }
  private isId(v: string): boolean { const t = this.peek(); return t.t === 'id' && t.v === v; }
  private next(): Token { return this.toks[this.p++]; }
  private expectOp(v: string): void {
    if (!this.isOp(v)) throw new Error(`Expected "${v}" in rules expression.`);
    this.p += 1;
  }

  parseAll(): Expr {
    const e = this.ternary();
    if (this.peek().t !== 'eof') throw new Error('Trailing tokens in rules expression.');
    return e;
  }

  private ternary(): Expr {
    const test = this.or();
    if (!this.isOp('?')) return test;
    this.p += 1;
    const then = this.ternary();
    this.expectOp(':');
    return { k: 'cond', test, then, else: this.ternary() };
  }

  private or(): Expr {
    let left = this.and();
    while (this.isOp('||')) { this.p += 1; left = { k: 'binary', op: '||', left, right: this.and() }; }
    return left;
  }

  private and(): Expr {
    let left = this.relation();
    while (this.isOp('&&')) { this.p += 1; left = { k: 'binary', op: '&&', left, right: this.relation() }; }
    return left;
  }

  private relation(): Expr {
    let left = this.additive();
    for (;;) {
      const t = this.peek();
      if (t.t === 'op' && ['==', '!=', '<', '<=', '>', '>='].includes(t.v)) {
        this.p += 1;
        left = { k: 'binary', op: t.v, left, right: this.additive() };
      } else if (this.isId('in')) {
        this.p += 1;
        left = { k: 'binary', op: 'in', left, right: this.additive() };
      } else if (this.isId('is')) {
        this.p += 1;
        const type = this.next();
        if (type.t !== 'id') throw new Error('Expected a type after "is".');
        left = { k: 'is', arg: left, type: type.v };
      } else {
        return left;
      }
    }
  }

  private additive(): Expr {
    let left = this.multiplicative();
    while (this.isOp('+') || this.isOp('-')) {
      const op = (this.next() as { v: string }).v;
      left = { k: 'binary', op, left, right: this.multiplicative() };
    }
    return left;
  }

  private multiplicative(): Expr {
    let left = this.unary();
    while (this.isOp('*') || this.isOp('/') || this.isOp('%')) {
      const op = (this.next() as { v: string }).v;
      left = { k: 'binary', op, left, right: this.unary() };
    }
    return left;
  }

  private unary(): Expr {
    if (this.isOp('!') || this.isOp('-')) {
      const op = (this.next() as { v: string }).v;
      return { k: 'unary', op, arg: this.unary() };
    }
    return this.postfix();
  }

  private args(): Expr[] {
    this.expectOp('(');
    const args: Expr[] = [];
    if (!this.isOp(')')) {
      args.push(this.ternary());
      while (this.isOp(',')) { this.p += 1; args.push(this.ternary()); }
    }
    this.expectOp(')');
    return args;
  }

  private postfix(): Expr {
    let e = this.primary();
    for (;;) {
      if (this.isOp('.')) {
        this.p += 1;
        const name = this.next();
        if (name.t !== 'id') throw new Error('Expected a name after ".".');
        e = this.isOp('(') ? { k: 'method', obj: e, name: name.v, args: this.args() } : { k: 'member', obj: e, name: name.v };
      } else if (this.isOp('[')) {
        this.p += 1;
        const index = this.ternary();
        this.expectOp(']');
        e = { k: 'index', obj: e, index };
      } else {
        return e;
      }
    }
  }

  private primary(): Expr {
    const t = this.next();
    if (t.t === 'num' || t.t === 'str') return { k: 'lit', v: t.v };
    if (t.t === 'op' && t.v === '(') { const e = this.ternary(); this.expectOp(')'); return e; }
    if (t.t === 'op' && t.v === '[') {
      const items: Expr[] = [];
      if (!this.isOp(']')) {
        items.push(this.ternary());
        while (this.isOp(',')) { this.p += 1; if (!this.isOp(']')) items.push(this.ternary()); }
      }
      this.expectOp(']');
      return { k: 'list', items };
    }
    if (t.t === 'id') {
      if (t.v === 'true') return { k: 'lit', v: true };
      if (t.v === 'false') return { k: 'lit', v: false };
      if (t.v === 'null') return { k: 'lit', v: null };
      if (this.isOp('(')) return { k: 'call', fn: t.v, args: this.args() };
      return { k: 'var', name: t.v };
    }
    throw new Error('Unexpected token in rules expression.');
  }
}

export function parseExpression(src: string): Expr {
  return new Parser(tokenize(src)).parseAll();
}

// ---------------------------------------------------------------------------
// Rule functions
// ---------------------------------------------------------------------------

interface RuleFunction {
  params: string[];
  body: Expr;
  /** Source text of each top-level `&&` clause, for readable error messages. */
  clauses: Array<{ src: string; expr: Expr }>;
}

function splitTopLevelAnd(src: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (quote) {
      if (c === '\\') i += 1;
      else if (c === quote) quote = '';
      continue;
    }
    if (c === "'" || c === '"') quote = c;
    else if ('([{'.includes(c)) depth += 1;
    else if (')]}'.includes(c)) depth -= 1;
    else if (depth === 0 && src.startsWith('&&', i)) {
      parts.push(src.slice(start, i).trim());
      start = i + 2;
      i += 1;
    }
  }
  parts.push(src.slice(start).trim());
  return parts;
}

/** Extracts every `function name(params) { return expr; }` from a rules file. */
export function parseRuleFunctions(rawSource: string): Map<string, RuleFunction> {
  const source = stripComments(rawSource);
  const fns = new Map<string, RuleFunction>();
  const re = /function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) {
    let depth = 1;
    let i = re.lastIndex;
    let quote = '';
    for (; i < source.length && depth > 0; i += 1) {
      const c = source[i];
      if (quote) {
        if (c === '\\') i += 1;
        else if (c === quote) quote = '';
      } else if (c === "'" || c === '"') quote = c;
      else if (c === '{') depth += 1;
      else if (c === '}') depth -= 1;
    }
    const bodySrc = source.slice(re.lastIndex, i - 1).trim();
    const ret = /^return\s+([\s\S]*?);?\s*$/.exec(bodySrc);
    if (!ret) continue;
    try {
      const body = parseExpression(ret[1]);
      const clauses = splitTopLevelAnd(ret[1]).map((src) => ({ src: src.replace(/\s+/g, ' '), expr: parseExpression(src) }));
      fns.set(m[1], {
        params: m[2].split(',').map((p) => p.trim()).filter(Boolean),
        body,
        clauses,
      });
    } catch {
      // Access helpers use path syntax (/databases/$(database)/...) that validators never need.
      // DataRules checks that every function its validators reach did parse.
    }
  }
  return fns;
}

/** Removes `//` comments outside string literals (a comment may contain quotes or braces). */
function stripComments(src: string): string {
  let out = '';
  let quote = '';
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (quote) {
      out += c;
      if (c === '\\' && i + 1 < src.length) { out += src[i + 1]; i += 1; }
      else if (c === quote) quote = '';
    } else if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i += 1;
      out += '\n';
    } else {
      if (c === "'" || c === '"') quote = c;
      out += c;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Evaluation (errors propagate like Firestore rules: `false && error` is false,
// `true || error` is true, anything else involving an error is an error = deny)
// ---------------------------------------------------------------------------

class RuleEvalError extends Error {}
const fail = (msg: string): never => { throw new RuleEvalError(msg); };

function isMap(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);
}

function sizeOf(v: unknown): number {
  if (typeof v === 'string') return [...v].length;
  if (Array.isArray(v)) return v.length;
  if (isMap(v)) return Object.keys(v).length;
  return fail('size() on a value without a size');
}

function equal(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => equal(x, b[i]));
  if (isMap(a) && isMap(b)) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => k in b && equal(a[k], b[k]));
  }
  return a === b;
}

const regexCache = new Map<string, RegExp>();
function fullMatch(s: string, pattern: string): boolean {
  let re = regexCache.get(pattern);
  if (!re) {
    re = new RegExp(`^(?:${pattern})$`, 'u');
    regexCache.set(pattern, re);
  }
  return re.test(s);
}

function asList(v: unknown): unknown[] {
  return Array.isArray(v) ? v : fail('expected a list');
}

class Evaluator {
  private depth = 0;
  private readonly fns: Map<string, RuleFunction>;
  constructor(fns: Map<string, RuleFunction>) {
    this.fns = fns;
  }

  call(name: string, args: unknown[]): unknown {
    const fn = this.fns.get(name) || fail(`unknown rule function ${name}`);
    if (fn.params.length !== args.length) fail(`wrong argument count for ${name}`);
    if (this.depth > 30) fail('rules recursion too deep');
    this.depth += 1;
    try {
      const scope = new Map(fn.params.map((p, i) => [p, args[i]]));
      return this.eval(fn.body, scope);
    } finally {
      this.depth -= 1;
    }
  }

  private bool(e: Expr, scope: Map<string, unknown>): boolean {
    const v = this.eval(e, scope);
    return typeof v === 'boolean' ? v : fail('expected a boolean');
  }

  private tryBool(e: Expr, scope: Map<string, unknown>): boolean | RuleEvalError {
    try {
      return this.bool(e, scope);
    } catch (err) {
      if (err instanceof RuleEvalError) return err;
      throw err;
    }
  }

  eval(e: Expr, scope: Map<string, unknown>): unknown {
    switch (e.k) {
      case 'lit':
        return e.v;
      case 'list':
        return e.items.map((x) => this.eval(x, scope));
      case 'var':
        return scope.has(e.name) ? scope.get(e.name) : fail(`unknown variable ${e.name}`);
      case 'member': {
        const obj = this.eval(e.obj, scope);
        if (!isMap(obj) || !(e.name in obj)) fail(`missing field ${e.name}`);
        return (obj as Record<string, unknown>)[e.name];
      }
      case 'index': {
        const obj = this.eval(e.obj, scope);
        const idx = this.eval(e.index, scope);
        if (Array.isArray(obj) && typeof idx === 'number') {
          return idx >= 0 && idx < obj.length ? obj[idx] : fail('list index out of range');
        }
        if (isMap(obj) && typeof idx === 'string') return idx in obj ? obj[idx] : fail(`missing field ${idx}`);
        return fail('bad index');
      }
      case 'call':
        return this.call(e.fn, e.args.map((a) => this.eval(a, scope)));
      case 'method': {
        const obj = this.eval(e.obj, scope);
        const args = e.args.map((a) => this.eval(a, scope));
        switch (e.name) {
          case 'keys':
            return isMap(obj) ? Object.keys(obj) : fail('keys() on a non-map');
          case 'size':
            return sizeOf(obj);
          case 'hasAll': {
            const list = asList(obj);
            return asList(args[0]).every((x) => list.some((y) => equal(x, y)));
          }
          case 'hasAny': {
            const list = asList(obj);
            return asList(args[0]).some((x) => list.some((y) => equal(x, y)));
          }
          case 'hasOnly': {
            const allowed = asList(args[0]);
            return asList(obj).every((x) => allowed.some((y) => equal(x, y)));
          }
          case 'matches':
            return typeof obj === 'string' && typeof args[0] === 'string' ? fullMatch(obj, args[0]) : fail('matches() needs strings');
          case 'lower':
            return typeof obj === 'string' ? obj.toLowerCase() : fail('lower() on a non-string');
          case 'upper':
            return typeof obj === 'string' ? obj.toUpperCase() : fail('upper() on a non-string');
          default:
            return fail(`unsupported method ${e.name}`);
        }
      }
      case 'unary': {
        if (e.op === '!') return !this.bool(e.arg, scope);
        const v = this.eval(e.arg, scope);
        return typeof v === 'number' ? -v : fail('negating a non-number');
      }
      case 'is': {
        const v = this.eval(e.arg, scope);
        switch (e.type) {
          case 'string': return typeof v === 'string';
          case 'bool': return typeof v === 'boolean';
          case 'int': return typeof v === 'number' && Number.isInteger(v);
          case 'float': return typeof v === 'number' && !Number.isInteger(v);
          case 'number': return typeof v === 'number' && Number.isFinite(v);
          case 'timestamp': return v instanceof Date;
          case 'list': return Array.isArray(v);
          case 'map': return isMap(v);
          case 'null': return v === null;
          default: return fail(`unsupported type ${e.type}`);
        }
      }
      case 'cond':
        return this.bool(e.test, scope) ? this.eval(e.then, scope) : this.eval(e.else, scope);
      case 'binary': {
        if (e.op === '&&' || e.op === '||') {
          const stop = e.op === '||';
          const l = this.tryBool(e.left, scope);
          if (l === stop) return stop;
          const r = this.tryBool(e.right, scope);
          if (r === stop) return stop;
          if (l instanceof RuleEvalError) throw l;
          if (r instanceof RuleEvalError) throw r;
          return !stop;
        }
        const l = this.eval(e.left, scope);
        const r = this.eval(e.right, scope);
        switch (e.op) {
          case '==': return equal(l, r);
          case '!=': return !equal(l, r);
          case 'in':
            if (Array.isArray(r)) return r.some((x) => equal(l, x));
            if (isMap(r)) return typeof l === 'string' && l in r;
            return fail('"in" needs a list or map');
          case '<': case '<=': case '>': case '>=': {
            const a = l instanceof Date ? l.getTime() : l;
            const b = r instanceof Date ? r.getTime() : r;
            if (!((typeof a === 'number' && typeof b === 'number') || (typeof a === 'string' && typeof b === 'string'))) {
              fail('comparing values of different types');
            }
            const x = a as number | string;
            const y = b as number | string;
            return e.op === '<' ? x < y : e.op === '<=' ? x <= y : e.op === '>' ? x > y : x >= y;
          }
          case '+':
            if (typeof l === 'number' && typeof r === 'number') return l + r;
            if (typeof l === 'string' && typeof r === 'string') return l + r;
            return fail('bad operands for +');
          case '-': case '*': case '/': case '%':
            if (typeof l !== 'number' || typeof r !== 'number') fail('arithmetic on non-numbers');
            return e.op === '-' ? (l as number) - (r as number)
              : e.op === '*' ? (l as number) * (r as number)
              : e.op === '/' ? (l as number) / (r as number)
              : (l as number) % (r as number);
          default:
            return fail(`unsupported operator ${e.op}`);
        }
      }
    }
  }

  /** Returns null when valid, otherwise the first failing top-level clause. */
  explain(name: string, args: unknown[]): string | null {
    let ok: boolean | RuleEvalError;
    try {
      ok = this.call(name, args) === true;
    } catch (err) {
      if (!(err instanceof RuleEvalError)) throw err;
      ok = err;
    }
    if (ok === true) return null;
    const fn = this.fns.get(name)!;
    const scope = new Map(fn.params.map((p, i) => [p, args[i]]));
    for (const clause of fn.clauses) {
      if (this.tryBool(clause.expr, scope) !== true) {
        return clause.src.length > 220 ? `${clause.src.slice(0, 217)}...` : clause.src;
      }
    }
    return ok instanceof RuleEvalError ? ok.message : `${name} failed`;
  }
}

// ---------------------------------------------------------------------------
// Which validator guards which collection
// ---------------------------------------------------------------------------

const TOP_LEVEL_VALIDATORS: Record<string, string> = {
  platformAdmins: 'isValidPlatformAdmin',
  userMemberships: 'isValidUserMembership',
  companyInvites: 'isValidCompanyInvite',
  publicBranding: 'isValidPublicBranding',
  companies: 'isValidCompany',
  platformAuditLogs: 'isValidAuditLog',
};

const COMPANY_VALIDATORS: Record<string, string> = {
  brandingAssets: 'isValidBrandingAssets',
  members: 'isValidCompanyMember',
  auditLogs: 'isValidCompanyAuditLog',
  leads: 'isValidLead',
  interactions: 'isValidInteraction',
  followups: 'isValidFollowUp',
  importHistory: 'isValidImportHistory',
  notifications: 'isValidNotification',
  integrations: 'isValidIntegrationById',
  integrationEvents: 'isValidIntegrationEvent',
  workforce_states: 'isValidWorkforceState',
  attendance_sessions: 'isValidAttendanceSession',
  break_sessions: 'isValidBreakSession',
  employee_activity_events: 'isValidEmployeeActivityEvent',
  field_meetings: 'isValidFieldMeeting',
  meeting_reports: 'isValidMeetingReport',
  attendance_settings: 'isValidAttendanceSettings',
  attendance_correction_requests: 'isValidAttendanceCorrectionRequest',
  employee_teams: 'isValidEmployeeTeam',
  holidays: 'isValidCompanyHoliday',
  approved_leave_records: 'isValidApprovedLeaveRecord',
};

/** Fields whose value is fixed once a document exists (as in the rules' update clauses). */
const IMMUTABLE_FIELDS = ['id', 'companyId', 'createdByUid', 'createdAt'];
/** A membership may move to another company when its owner claims a new invite. */
const MUTABLE_COMPANY_ID = new Set(['userMemberships']);

const MAX_DOC_BYTES = 1024 * 1024;
const MAX_DEPTH = 20;
const RESERVED_TOP_KEYS = new Set(['_id', '_parent', '_v']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function structuralProblem(value: unknown, depth = 0, where = ''): string | null {
  if (depth > MAX_DEPTH) return `nesting deeper than ${MAX_DEPTH} levels at ${where || 'root'}`;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const p = structuralProblem(value[i], depth + 1, `${where}[${i}]`);
      if (p) return p;
    }
    return null;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return `non-finite number at ${where}`;
  if (isMap(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (!k || k.startsWith('$') || k.includes('.') || k.includes('\0') || FORBIDDEN_KEYS.has(k)) {
        return `field name "${k.slice(0, 40)}" is not allowed`;
      }
      if (depth === 0 && RESERVED_TOP_KEYS.has(k)) return `field name "${k}" is reserved`;
      const p = structuralProblem(v, depth + 1, where ? `${where}.${k}` : k);
      if (p) return p;
    }
  }
  return null;
}

function approxSize(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value, (_k, v) => (v instanceof Date ? 0 : v)) || '', 'utf8');
}

export class DataRules {
  private readonly evaluator: Evaluator;

  private readonly fns: Map<string, RuleFunction>;

  constructor(fns: Map<string, RuleFunction>) {
    this.fns = fns;
    this.evaluator = new Evaluator(fns);
    const needed = [...Object.values(TOP_LEVEL_VALIDATORS), ...Object.values(COMPANY_VALIDATORS), 'isValidId', 'isValidCompanyId'];
    // Walk every function the validators can reach; all of them must have parsed.
    const missing = new Set<string>();
    const seen = new Set<string>();
    const visit = (e: Expr): void => {
      switch (e.k) {
        case 'call':
          if (!seen.has(e.fn)) {
            seen.add(e.fn);
            const fn = fns.get(e.fn);
            if (fn) visit(fn.body);
            else missing.add(e.fn);
          }
          e.args.forEach(visit);
          return;
        case 'list': e.items.forEach(visit); return;
        case 'member': visit(e.obj); return;
        case 'index': visit(e.obj); visit(e.index); return;
        case 'method': visit(e.obj); e.args.forEach(visit); return;
        case 'unary': visit(e.arg); return;
        case 'is': visit(e.arg); return;
        case 'binary': visit(e.left); visit(e.right); return;
        case 'cond': visit(e.test); visit(e.then); visit(e.else); return;
        default: return;
      }
    };
    for (const name of needed) visit({ k: 'call', fn: name, args: [] });
    if (missing.size) {
      throw new Error(`firestore.rules validators could not be read: ${[...missing].join(', ')}`);
    }
  }

  static fromFile(file = fileURLToPath(new URL('../../firestore.rules', import.meta.url))): DataRules {
    return new DataRules(parseRuleFunctions(fs.readFileSync(file, 'utf8')));
  }

  /** Returns null when the write is valid, otherwise a short reason. Deletes are always valid here. */
  check(docPath: string, before: Record<string, unknown> | null, after: Record<string, unknown> | null): string | null {
    if (after === null) return null;

    const structural = structuralProblem(after);
    if (structural) return structural;
    if (approxSize(after) > MAX_DOC_BYTES) return 'document is larger than 1 MB';

    const seg = docPath.split('/');
    let validator: string | undefined;
    let args: unknown[] = [after];
    const docId = seg[seg.length - 1];

    if (seg.length === 2) {
      validator = TOP_LEVEL_VALIDATORS[seg[0]];
      const idCheck = seg[0] === 'companies' || seg[0] === 'publicBranding' ? 'isValidCompanyId' : 'isValidId';
      if (validator && this.evaluator.call(idCheck, [docId]) !== true) return 'invalid document id';
    } else if (seg.length === 4 && seg[0] === 'companies') {
      if (this.evaluator.call('isValidCompanyId', [seg[1]]) !== true) return 'invalid company id';
      validator = COMPANY_VALIDATORS[seg[2]];
      if (validator && this.evaluator.call('isValidId', [docId]) !== true) return 'invalid document id';
      if (seg[2] === 'integrations') args = [docId, after];
    }

    if (seg.length === 4 && seg[2] === 'automation_rules') {
      if (after.id !== docId || after.companyId !== seg[1]) return 'automation rule id or company does not match its path';
      if (before && !equal(before.createdAt, after.createdAt)) return 'field "createdAt" cannot be changed';
      return automationRuleProblem(after);
    }

    if (!validator) return null; // Collections without rules keep only the structural checks.

    if (typeof after.id === 'string' && after.id !== docId) return 'field "id" must match the document id';
    if (before) {
      for (const field of IMMUTABLE_FIELDS) {
        if (field === 'companyId' && MUTABLE_COMPANY_ID.has(seg[0])) continue;
        if (field in before && !equal(before[field], after[field])) return `field "${field}" cannot be changed`;
      }
    }

    return this.evaluator.explain(validator, args);
  }
}

let shared: DataRules | null = null;
export function dataRules(): DataRules {
  if (!shared) shared = DataRules.fromFile();
  return shared;
}
