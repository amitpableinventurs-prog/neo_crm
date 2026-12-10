import { describe, expect, it } from 'vitest';
import type { FollowUp, Lead } from '../types/crm';
import { draftMessage, nextBestAction, pickContactChannel, rankLeadsForAttention, scoreLead } from './smartInsights';

const NOW = new Date('2026-12-10T06:30:00Z'); // 12:00 IST
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3600000).toISOString();
const ahead = (hours: number) => new Date(NOW.getTime() + hours * 3600000).toISOString();

function lead(overrides: Partial<Lead> = {}): Lead {
  return {
    id: 'lead_1',
    companyId: 'comp_demo',
    fullName: 'Ravi Kumar',
    companyOrOrg: '',
    email: 'ravi@example.com',
    phone: '+91 98765 43210',
    source: 'Website',
    stage: 'Contacted',
    temperature: 'warm',
    dealValueInr: 500000,
    assignedToUid: 'u1',
    assignedToName: 'Asha',
    nextFollowUpAt: '',
    lastContactedAt: ago(24),
    notesSummary: '',
    status: 'open',
    createdByUid: 'u1',
    createdAt: ago(72),
    ...overrides,
  } as Lead;
}

function followUp(dueAt: string, overrides: Partial<FollowUp> = {}): FollowUp {
  return {
    id: 'fu_1', companyId: 'comp_demo', leadId: 'lead_1', leadName: 'Ravi Kumar', assignedToUid: 'u1',
    assignedToName: 'Asha', dueAt, type: 'call', note: '', status: 'pending', createdByUid: 'u1', ...overrides,
  } as FollowUp;
}

const ctx = { now: NOW, timezone: 'Asia/Kolkata' };

describe('scoreLead', () => {
  it('ranks a hot, advanced, recently contacted lead above a cold, stale one', () => {
    const hot = scoreLead(lead({ temperature: 'hot', stage: 'Negotiation', lastContactedAt: ago(5) }), ctx);
    const cold = scoreLead(lead({ temperature: 'cold', stage: 'New Enquiry', lastContactedAt: ago(24 * 30) }), ctx);
    expect(hot.score).toBeGreaterThan(70);
    expect(hot.grade).toBe('A');
    expect(cold.score).toBeLessThan(35);
    expect(cold.grade).toBe('D');
  });

  it('explains the score with factors', () => {
    const s = scoreLead(lead({ temperature: 'hot', source: 'Referral' }), ctx);
    expect(s.factors.map((f) => f.label)).toEqual(expect.arrayContaining(['Hot lead', 'High-intent source: Referral']));
  });

  it('pins closed leads to 100 / 0 and keeps open leads within 0-99', () => {
    expect(scoreLead(lead({ status: 'won' }), ctx).score).toBe(100);
    expect(scoreLead(lead({ status: 'lost' }), ctx).score).toBe(0);
    const best = scoreLead(lead({ temperature: 'hot', stage: 'Ready to Purchase', source: 'Referral', followUpDateAgreed: true }), { ...ctx, interactionCount: 5, medianDealValue: 1 });
    expect(best.score).toBeLessThanOrEqual(99);
  });

  it('penalises overdue follow-ups and do-not-contact', () => {
    const base = scoreLead(lead(), ctx).score;
    expect(scoreLead(lead(), { ...ctx, followUps: [followUp(ago(30))] }).score).toBeLessThan(base);
    expect(scoreLead(lead({ doNotContact: true }), ctx).score).toBeLessThan(base);
  });

  it('reads legacy company-local lastContactedAt values', () => {
    // 2026-12-10T11:00 in IST is 1 hour before NOW
    const s = scoreLead(lead({ lastContactedAt: '2026-12-10T11:00' }), ctx);
    expect(s.factors.map((f) => f.label)).toContain('Contacted in the last 3 days');
  });
});

describe('nextBestAction', () => {
  it('asks for an immediate first contact on a fresh enquiry', () => {
    const a = nextBestAction(lead({ lastContactedAt: '', createdAt: ago(0.5) }), ctx);
    expect(a.kind).toBe('first_contact');
    expect(a.urgency).toBe('now');
  });

  it('flags an overdue follow-up before anything else', () => {
    const a = nextBestAction(lead({ temperature: 'hot', stage: 'Negotiation' }), { ...ctx, followUps: [followUp(ago(50))] });
    expect(a.kind).toBe('overdue_follow_up');
    expect(a.reason).toMatch(/2 days ago/);
  });

  it('uses the lead nextFollowUpAt as well as follow-up records', () => {
    expect(nextBestAction(lead({ nextFollowUpAt: ago(3) }), ctx).kind).toBe('overdue_follow_up');
    expect(nextBestAction(lead({ nextFollowUpAt: ahead(3) }), ctx).kind).toBe('follow_up_today');
  });

  it('asks to schedule a hot lead with nothing planned', () => {
    expect(nextBestAction(lead({ temperature: 'hot' }), ctx).kind).toBe('schedule_hot');
  });

  it('suggests closing in negotiation and re-engaging stale leads', () => {
    expect(nextBestAction(lead({ stage: 'Negotiation' }), ctx).kind).toBe('close_deal');
    expect(nextBestAction(lead({ lastContactedAt: ago(24 * 10) }), ctx).kind).toBe('reengage');
  });

  it('respects opt-outs and closed leads', () => {
    expect(nextBestAction(lead({ doNotContact: true }), ctx)).toMatchObject({ kind: 'do_not_contact', channel: null });
    expect(nextBestAction(lead({ status: 'won' }), ctx).kind).toBe('closed');
    expect(nextBestAction(lead({ isArchived: true }), ctx).kind).toBe('closed');
  });

  it('is on track when a future follow-up exists', () => {
    expect(nextBestAction(lead(), { ...ctx, followUps: [followUp(ahead(48))] })).toMatchObject({ kind: 'on_track', urgency: 'none' });
  });
});

describe('pickContactChannel', () => {
  it('honours preference and opt-outs', () => {
    expect(pickContactChannel(lead({ preferredChannel: 'whatsapp' }))).toBe('whatsapp');
    expect(pickContactChannel(lead({ optOutCall: true }))).toBe('whatsapp');
    expect(pickContactChannel(lead({ optOutCall: true, optOutWhatsApp: true }))).toBe('email');
    expect(pickContactChannel(lead({ optOutCall: true, optOutWhatsApp: true, email: '' }))).toBeNull();
    expect(pickContactChannel(lead({ preferredChannel: 'email', optOutEmail: true }))).toBe('call');
  });
});

describe('rankLeadsForAttention', () => {
  it('puts urgent leads first and drops closed or on-track ones', () => {
    const leads = [
      lead({ id: 'on_track', nextFollowUpAt: ahead(72) }),
      lead({ id: 'stale', lastContactedAt: ago(24 * 20) }),
      lead({ id: 'fresh', lastContactedAt: '', createdAt: ago(0.2) }),
      lead({ id: 'won', status: 'won' }),
    ];
    const ranked = rankLeadsForAttention(leads, ctx, 10).map((i) => i.lead.id);
    expect(ranked[0]).toBe('fresh');
    expect(ranked).toContain('stale');
    expect(ranked).not.toContain('won');
    expect(ranked).not.toContain('on_track');
  });
});

describe('draftMessage', () => {
  it('writes a personalised draft for the action', () => {
    const l = lead({ productInterest: 'SUV Model X', lastContactedAt: '', createdAt: ago(0.2) });
    const d = draftMessage(l, nextBestAction(l, ctx), { companyName: 'Demo Motors', senderName: 'Asha' });
    expect(d.body).toMatch(/^Hello Ravi, thank you for your interest in SUV Model X/);
    expect(d.body).toMatch(/Asha\nDemo Motors$/);
    expect(d.subject).toMatch(/Demo Motors/);
  });
});
