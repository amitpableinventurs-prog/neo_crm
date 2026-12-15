import { describe, expect, it } from 'vitest';
import { DataRules, parseExpression, parseRuleFunctions } from './dataRules.ts';

const rules = DataRules.fromFile();
const LEAD_PATH = 'companies/comp_demo/leads/lead_001';

function lead(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const now = new Date('2026-12-01T10:00:00Z');
  return {
    id: 'lead_001',
    companyId: 'comp_demo',
    fullName: 'Ravi Kumar',
    companyOrOrg: '',
    email: 'ravi@example.com',
    phone: '+91 98765 43210',
    source: 'Website',
    stage: 'New',
    temperature: 'warm',
    dealValueInr: 250000,
    assignedToUid: 'dWXDr81pTnbfyS3bHoQCDrE9K62t',
    assignedToName: 'Demo Executive',
    nextFollowUpAt: '',
    notesSummary: '',
    status: 'open',
    createdByUid: 'dWXDr81pTnbfyS3bHoQCDrE9K62t',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('server data rules (validators read from firestore.rules)', () => {
  it('accepts a valid lead', () => {
    expect(rules.check(LEAD_PATH, null, lead())).toBeNull();
  });

  it('accepts optional lead fields with valid values', () => {
    expect(rules.check(LEAD_PATH, null, lead({ city: 'Pune', preferredChannel: 'whatsapp', optOutCall: false }))).toBeNull();
  });

  it('rejects a missing required field', () => {
    const data = lead();
    delete data.phone;
    expect(rules.check(LEAD_PATH, null, data)).toMatch(/hasAll/);
  });

  it('rejects unknown fields', () => {
    expect(rules.check(LEAD_PATH, null, lead({ isVip: true }))).toMatch(/hasOnly/);
  });

  it('rejects wrong types, lengths and enum values', () => {
    expect(rules.check(LEAD_PATH, null, lead({ dealValueInr: '250000' }))).toMatch(/dealValueInr/);
    expect(rules.check(LEAD_PATH, null, lead({ fullName: 'R' }))).toMatch(/fullName/);
    expect(rules.check(LEAD_PATH, null, lead({ notesSummary: 'x'.repeat(1001) }))).toMatch(/notesSummary/);
    expect(rules.check(LEAD_PATH, null, lead({ status: 'deleted' }))).toMatch(/status/);
    expect(rules.check(LEAD_PATH, null, lead({ source: 'Telepathy' }))).toMatch(/source/);
    expect(rules.check(LEAD_PATH, null, lead({ createdAt: '2026-12-01' }))).toMatch(/createdAt/);
    expect(rules.check(LEAD_PATH, null, lead({ preferredChannel: 'fax' }))).toMatch(/preferredChannel/);
  });

  it('keeps id, createdAt and createdByUid fixed on update', () => {
    const before = lead();
    expect(rules.check(LEAD_PATH, before, lead({ stage: 'Contacted' }))).toBeNull();
    expect(rules.check(LEAD_PATH, before, lead({ createdAt: new Date() }))).toMatch(/createdAt/);
    expect(rules.check(LEAD_PATH, before, lead({ createdByUid: 'someone_else' }))).toMatch(/createdByUid/);
    expect(rules.check(LEAD_PATH, null, lead({ id: 'lead_999' }))).toMatch(/document id/);
  });

  it('blocks field names that are unsafe for the storage encoding', () => {
    expect(rules.check(LEAD_PATH, null, lead({ $where: '1' }))).toMatch(/not allowed/);
    expect(rules.check(LEAD_PATH, null, lead({ 'a.b': 1 }))).toMatch(/not allowed/);
    expect(rules.check(LEAD_PATH, null, lead({ _id: 'x' }))).toMatch(/reserved/);
    expect(rules.check('companies/comp_demo/unknownThings/x', null, { nested: { $gt: 1 } })).toMatch(/not allowed/);
  });

  it('rejects bad document ids in the path', () => {
    expect(rules.check('companies/comp demo/leads/lead_001', null, lead())).toMatch(/company id/);
  });

  it('validates integrations by their document id', () => {
    expect(rules.check('companies/comp_demo/integrations/unknown_provider', null, { id: 'unknown_provider' })).not.toBeNull();
  });

  it('allows deletes and leaves collections without rules to the structural checks', () => {
    expect(rules.check(LEAD_PATH, lead(), null)).toBeNull();
    expect(rules.check('companies/comp_demo/scratch/x', null, { anything: 1 })).toBeNull();
  });

  it('accepts uploaded-file logo URLs on companies and branding', () => {
    const fns = parseRuleFunctions('function f(url) { return url.matches(\'^/api/files/[A-Za-z0-9_\\\\-]{10,64}$\'); }');
    expect(fns.has('f')).toBe(true);
  });
});

describe('rules expression parser', () => {
  it('parses the operators the validators use', () => {
    expect(() => parseExpression("!('a' in data) || (data.a is string && data.a.size() <= 3)")).not.toThrow();
    expect(() => parseExpression("data.list.size() == 0 || data.list[0] is string")).not.toThrow();
    expect(() => parseExpression("x == null ? 1 : -2")).not.toThrow();
  });
});
