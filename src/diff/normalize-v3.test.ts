/**
 * Rules v3: countdowns ("12 days left"), participant counts and listing
 * counts ("Showing 24 hackathons"). The guards below are what they must NOT
 * hide: real dates and deadlines, and added or removed items.
 */
import { describe, expect, it } from 'vitest';
import { diffNormalized } from './detect.js';
import {
  CURRENT_RULES,
  maskCountdowns,
  maskListingCounts,
  maskParticipantCounts,
  normalize,
  protectedTokens,
} from './normalize.js';

describe('maskCountdowns', () => {
  it.each([
    ['12 days left', '{countdown}'],
    ['1 day left', '{countdown}'],
    ['3 hours remaining', '{countdown}'],
    ['about 2 months left', 'about {countdown}'],
    ['5 days to go!', '{countdown}!'],
    ['2 days, 4 hours left', '{countdown}'],
    ['3d 4h left', '{countdown}'],
    ['Ends in 3 days', 'Ends in {countdown}'],
    ['Submissions close in 12 hours', 'Submissions close in {countdown}'],
    ['Starts in a week', 'Starts in {countdown}'],
    ['Due in 6 days', 'Due in {countdown}'],
  ])('%s', (input, expected) => {
    expect(maskCountdowns(input)).toBe(expected);
  });

  it.each([
    'Nov 11, 2026 - Jan 11, 2027',
    'Submissions close Jan 11, 2027',
    'A 3 day event',
    'Runs for 30 days',
    'Free for 14 days, then $9/month',
    '2 left in stock',
    'Only 3 seats left',
  ])('leaves alone: %s', (input) => {
    expect(maskCountdowns(input)).toBe(input);
  });

  it('keeps the deadline next to a countdown', () => {
    expect(maskCountdowns('Deadline: Jan 11, 2027 (12 days left)')).toBe(
      'Deadline: Jan 11, 2027 ({countdown})',
    );
  });
});

describe('maskParticipantCounts', () => {
  it.each([
    ['1,204 participants', '{count} participants'],
    ['340 Participants', '{count} Participants'],
    ['Participants: 88', 'Participants: {count}'],
    ['12 registrants', '{count} registrants'],
    ['500 attendees', '{count} attendees'],
  ])('%s', (input, expected) => {
    expect(maskParticipantCounts(input)).toBe(expected);
  });

  it.each([
    ['**9948** participants', '**{count}** participants'],
    ['**5561** participants', '**{count}** participants'],
    ['_88_ attendees', '_{count}_ attendees'],
  ])('allows markdown markers around the number: %s', (input, expected) => {
    expect(maskParticipantCounts(input)).toBe(expected);
  });

  it.each([
    'Teams of up to 4 participants',
    'Max 4 participants per team',
    'Teams of up to **4** participants',
    '$5,000 in prizes',
  ])('leaves alone: %s', (input) => {
    expect(maskParticipantCounts(input)).toBe(input);
  });
});

describe('maskListingCounts', () => {
  it.each([
    ['Showing 24 hackathons', 'Showing {count} hackathons'],
    ['Showing 1-20 of 345 hackathons', 'Showing {count} hackathons'],
    ['Showing 1–20 of 1,345 results', 'Showing {count} results'],
    ['Displaying 12 events', 'Displaying {count} events'],
  ])('%s', (input, expected) => {
    expect(maskListingCounts(input)).toBe(expected);
  });

  it('leaves alone a sentence that only starts like one', () => {
    expect(maskListingCounts('Showing off 3 new features')).toBe('Showing off 3 new features');
  });
});

describe('protectedTokens', () => {
  it('lists the dates in a block', () => {
    expect(protectedTokens('Nov 11, 2026 - Jan 11, 2027 · 12 days left')).toEqual([
      'Nov 11, 2026',
      'Jan 11, 2027',
    ]);
  });

  it('adds countdowns when they are not masked', () => {
    expect(protectedTokens('Jan 11, 2027 · 12 days left', { countdowns: false })).toEqual([
      'Jan 11, 2027',
      '12 days left',
    ]);
  });
});

const card = (o: { dates?: string; left?: string; people?: string; shown?: string } = {}) =>
  [
    '# Hackathons',
    '',
    `Showing ${o.shown ?? '24'} hackathons`,
    '',
    '## Open',
    '',
    `- **Build with Web Data** · ${o.dates ?? 'Nov 11, 2026 - Jan 11, 2027'} · ${o.left ?? '30 days left'} · ${o.people ?? '1,204'} participants`,
    '- **Crawl Jam** · Dec 1 - Dec 20, 2026 · 9 days left · 88 participants',
  ].join('\n');

const changed = (a: string, b: string, opts?: { countdowns?: boolean }) =>
  diffNormalized(normalize(a, undefined, 'v3', opts), normalize(b, undefined, 'v3', opts)).changed;

describe('participant counts in markdown bold (Devpost)', () => {
  it('does not alert when only a bold participant count changes', () => {
    expect(changed('**9948** participants', '**5561** participants')).toBe(false);
  });

  it('still alerts when a team-size limit changes', () => {
    expect(changed('up to 4 participants', 'up to 5 participants')).toBe(true);
  });
});

describe('normalize with rules v3', () => {
  it('is the current rules version', () => {
    expect(CURRENT_RULES).toBe('v3');
  });

  it('ignores a countdown ticking, participants and the listing count', () => {
    expect(changed(card(), card({ left: '29 days left', people: '1,377', shown: '25' }))).toBe(
      false,
    );
  });

  it('reports a moved date range', () => {
    expect(changed(card(), card({ dates: 'Nov 11, 2026 - Jan 18, 2027' }))).toBe(true);
  });

  it('reports an added item', () => {
    expect(changed(card(), `${card()}\n- **New Jam** · Jan 5 - Jan 9, 2027 · 40 days left`)).toBe(
      true,
    );
  });

  it('reports every countdown tick when countdown masking is off', () => {
    expect(changed(card(), card({ left: '29 days left' }), { countdowns: false })).toBe(true);
    // Counts are still noise either way.
    expect(changed(card(), card({ people: '1,377' }), { countdowns: false })).toBe(false);
  });

  it('leaves v2 exactly as it was (the benchmark replays it)', () => {
    expect(normalize('12 days left · 340 participants', undefined, 'v2').text).toBe(
      '12 days left · 340 participants',
    );
  });
});
