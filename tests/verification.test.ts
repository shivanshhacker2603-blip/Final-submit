import { describe, expect, test } from 'bun:test';
import type { AssessmentCheck } from '../src/shared/schemas';
import { extractHeuristically } from '../src/server/ai/heuristic';
import { migrate } from '../src/server/db/client';
import { openSqliteDatabase } from '../src/server/db/sqlite';
import { IncidentRepository, type NewIncidentRow } from '../src/server/db/incidents.repository';
import { SignalRepository } from '../src/server/db/signals.repository';
import {
  areasOverlap,
  assessReport,
  buildCompletenessCheck,
  computeConfidence,
  deriveStatus,
} from '../src/server/services/verification';
import type { WeatherChecker, WeatherSnapshot } from '../src/server/services/weather';

const FIXED_NOW = new Date('2026-06-01T09:00:00.000Z');

async function setup(weather: WeatherChecker = { current: () => Promise.resolve(null) }, weatherEnabled = true) {
  const db = openSqliteDatabase(':memory:');
  await migrate(db);
  const incidents = new IncidentRepository(db);
  const signals = new SignalRepository(db);
  return {
    db,
    incidents,
    signals,
    deps: { signals, incidents, weather, weatherEnabled, now: () => FIXED_NOW },
  };
}

const floodedChennaiExtraction = () =>
  extractHeuristically({
    language: 'en',
    text: 'Flood water is rising fast near Adyar bridge in Chennai. Three children are stuck on the first floor and we need a boat and drinking water.',
  });

async function insertIncident(repo: IncidentRepository, override: Partial<NewIncidentRow> = {}): Promise<void> {
  const base: NewIncidentRow = {
    id: crypto.randomUUID(),
    createdAt: FIXED_NOW.toISOString(),
    status: 'new',
    category: 'flood',
    severity: 'low',
    title: 'Earlier flood report',
    summary: 'Water on the road reported earlier in the day near Adyar.',
    locationText: 'Adyar, Chennai',
    region: 'Tamil Nadu, India',
    latitude: 13.08,
    longitude: 80.27,
    peopleAffected: 2,
    lifeThreat: false,
    vulnerableGroups: [],
    needs: ['shelter'],
    hazards: [],
    missingInfo: [],
    priorityScore: 20,
    priorityBand: 'S4',
    priorityFactors: [],
    verificationStatus: 'unverified',
    confidence: 0.4,
    checks: [],
    engine: 'heuristic',
    engineNote: null,
    sourceType: 'text',
    voiceUsed: false,
    language: 'en',
    rawText: 'Water on the road near Adyar.',
    redactedText: 'Water on the road near Adyar.',
  };
  await repo.create({ ...base, ...override });
}

async function signal(
  signals: SignalRepository,
  input: {
    area: string;
    category: 'flood' | null;
    body?: string;
    kind?: 'weather' | 'traffic' | 'news' | 'field';
    origin?: 'connector' | 'operator';
  },
): Promise<void> {
  await signals.create(
    {
      id: crypto.randomUUID(),
      kind: input.kind ?? 'weather',
      headline: 'Regional rainfall alert',
      body: input.body ?? 'Heavy rainfall warning in force for the district.',
      area: input.area,
      category: input.category,
      severity: 'high',
      observedAt: new Date(FIXED_NOW.getTime() - 30 * 60 * 1000).toISOString(),
      sourceName: 'Test Met Office',
      sourceUrl: null,
      origin: input.origin ?? 'connector',
    },
    FIXED_NOW.toISOString(),
  );
}

describe('area matching', () => {
  test('matches on meaningful shared tokens', () => {
    expect(areasOverlap('Adyar Chennai', 'near the Adyar bridge, Chennai')).toBe(true);
    expect(areasOverlap('Guwahati ward 12', 'Adyar Chennai')).toBe(false);
  });

  test('ignores stop words that would otherwise match everything', () => {
    expect(areasOverlap('the road near the city', 'a street in the town')).toBe(false);
  });
});

describe('verification scoring', () => {
  test('completeness distinguishes pass, warn and fail', () => {
    expect(buildCompletenessCheck(floodedChennaiExtraction()).outcome).toBe('pass');

    const partial = { ...floodedChennaiExtraction(), needs: [] };
    expect(buildCompletenessCheck(partial).outcome).toBe('warn');

    const bare = { ...floodedChennaiExtraction(), needs: [], location: { text: 'Location not specified' } };
    expect(buildCompletenessCheck(bare).outcome).toBe('fail');
  });

  test('a photo-only report with no facts is unverified, never conflicting', async () => {
    const { deps } = await setup();
    const photoOnly = extractHeuristically({ language: 'en', text: '' });
    const assessment = await assessReport({ extraction: photoOnly, receivedAt: FIXED_NOW }, deps);

    expect(assessment.checks.find((check) => check.id === 'completeness')?.outcome).toBe('fail');
    expect(assessment.checks.find((check) => check.id === 'signal_corroboration')?.outcome).toBe('unavailable');
    expect(assessment.verificationStatus).toBe('unverified');
  });

  test('a report with no independent source stays unverified, however complete', async () => {
    const { deps } = await setup();
    const assessment = await assessReport({ extraction: floodedChennaiExtraction(), receivedAt: FIXED_NOW }, deps);

    expect(assessment.verificationStatus).toBe('unverified');
    expect(assessment.checks.find((check) => check.id === 'signal_corroboration')?.outcome).toBe('unavailable');
    expect(assessment.signalLinks).toHaveLength(0);
  });

  test('an authoritative signal for the same area corroborates the report', async () => {
    const { deps, signals } = await setup();
    await signal(signals, { area: 'Chennai Tamil Nadu', category: 'flood' });

    const assessment = await assessReport({ extraction: floodedChennaiExtraction(), receivedAt: FIXED_NOW }, deps);

    expect(assessment.verificationStatus).toBe('corroborated');
    expect(assessment.checks.find((check) => check.id === 'signal_corroboration')?.outcome).toBe('pass');
    expect(assessment.signalLinks).toHaveLength(1);
    expect(assessment.signalLinks[0]?.relation).toBe('corroborates');
    expect(assessment.confidence).toBeGreaterThanOrEqual(0.7);
  });

  test('live rainfall corroborates a flood report without stored signals', async () => {
    const rainy: WeatherChecker = {
      current: () =>
        Promise.resolve<WeatherSnapshot>({
          precipitationMm: 7.5,
          windSpeedKmh: 12,
          temperatureC: 26,
          weatherCode: 63,
          fetchedAt: FIXED_NOW.toISOString(),
        }),
    };
    const { deps } = await setup(rainy);
    const assessment = await assessReport({ extraction: floodedChennaiExtraction(), receivedAt: FIXED_NOW }, deps);

    const weather = assessment.checks.find((check) => check.id === 'live_weather');
    expect(weather?.outcome).toBe('pass');
    expect(weather?.detail).toContain('7.5');
    expect(assessment.verificationStatus).toBe('corroborated');
  });

  test('dry weather warns instead of confirming', async () => {
    const dry: WeatherChecker = {
      current: () =>
        Promise.resolve<WeatherSnapshot>({
          precipitationMm: 0,
          windSpeedKmh: 5,
          temperatureC: 31,
          weatherCode: 0,
          fetchedAt: FIXED_NOW.toISOString(),
        }),
    };
    const { deps } = await setup(dry);
    const assessment = await assessReport({ extraction: floodedChennaiExtraction(), receivedAt: FIXED_NOW }, deps);
    const weather = assessment.checks.find((check) => check.id === 'live_weather');
    expect(weather?.outcome).toBe('warn');
    expect(assessment.verificationStatus).toBe('unverified');
  });

  test('an operator-entered alert is context, never independent corroboration', async () => {
    const { deps, signals } = await setup();
    await signal(signals, { area: 'Adyar Chennai', category: 'flood', origin: 'operator' });

    const assessment = await assessReport({ extraction: floodedChennaiExtraction(), receivedAt: FIXED_NOW }, deps);
    const check = assessment.checks.find((entry) => entry.id === 'signal_corroboration');
    expect(check?.outcome).toBe('warn');
    expect(check?.detail).toContain('not independent evidence');
    expect(assessment.verificationStatus).toBe('unverified');
    expect(assessment.signalLinks[0]?.relation).toBe('context');
  });

  test('an official all-clear contradicts the report and blocks corroboration', async () => {
    const { deps, signals } = await setup();
    await signal(signals, {
      area: 'Adyar Chennai',
      category: 'flood',
      body: 'All clear — no flooding reported at Adyar; river is below the warning mark.',
    });

    const assessment = await assessReport({ extraction: floodedChennaiExtraction(), receivedAt: FIXED_NOW }, deps);
    expect(assessment.checks.find((check) => check.id === 'signal_corroboration')?.outcome).toBe('fail');
    expect(assessment.verificationStatus).toBe('conflicting');
    expect(assessment.signalLinks[0]?.relation).toBe('conflicts');
  });

  test('a same-area report with a very different severity warns about scale, not contradiction', async () => {
    const { deps, incidents } = await setup();
    await insertIncident(incidents, { severity: 'low', locationText: 'Adyar bridge, Chennai' });

    const assessment = await assessReport({ extraction: floodedChennaiExtraction(), receivedAt: FIXED_NOW }, deps);
    const duplicate = assessment.checks.find((check) => check.id === 'duplicate_scan');
    expect(duplicate?.outcome).toBe('warn');
    expect(duplicate?.detail).toContain('reconcile the scale');
    expect(assessment.verificationStatus).not.toBe('conflicting');
  });

  test('a same-area report of matching severity is only a duplicate warning', async () => {
    const { deps, incidents } = await setup();
    await insertIncident(incidents, { severity: 'critical', locationText: 'Adyar, Chennai' });

    const assessment = await assessReport({ extraction: floodedChennaiExtraction(), receivedAt: FIXED_NOW }, deps);
    const duplicate = assessment.checks.find((check) => check.id === 'duplicate_scan');
    expect(duplicate?.outcome).toBe('warn');
  });

  test('missing coordinates make the weather check unavailable, never failed', async () => {
    const { deps } = await setup();
    const extraction = { ...floodedChennaiExtraction(), location: { text: 'Adyar' } };
    const assessment = await assessReport({ extraction, receivedAt: FIXED_NOW }, deps);
    expect(assessment.checks.find((check) => check.id === 'live_weather')?.outcome).toBe('unavailable');
  });
});

describe('confidence and status derivation', () => {
  const check = (id: string, outcome: AssessmentCheck['outcome']): AssessmentCheck => ({
    id,
    label: id,
    outcome,
    detail: '',
  });

  test('confidence ignores unavailable checks and normalises the rest', () => {
    expect(computeConfidence([check('completeness', 'pass'), check('signal_corroboration', 'unavailable')])).toBe(1);
    expect(computeConfidence([check('completeness', 'pass'), check('signal_corroboration', 'fail')])).toBeCloseTo(
      0.46,
      1,
    );
    expect(computeConfidence([check('completeness', 'unavailable')])).toBe(0);
  });

  test('only explicit counter-evidence is conflicting', () => {
    expect(deriveStatus([check('completeness', 'pass'), check('signal_corroboration', 'fail')], 0.9)).toBe(
      'conflicting',
    );
    expect(
      deriveStatus(
        [check('completeness', 'pass'), check('duplicate_scan', 'pass'), check('signal_corroboration', 'fail')],
        1,
      ),
    ).toBe('conflicting');
  });

  test('a failed completeness check is uncertainty, not contradiction', () => {
    expect(deriveStatus([check('completeness', 'fail'), check('signal_corroboration', 'unavailable')], 0)).toBe(
      'unverified',
    );
    // Even alongside a corroborating duplicate scan, missing facts cannot make
    // the report contradictory.
    expect(deriveStatus([check('completeness', 'fail'), check('duplicate_scan', 'pass')], 0.3)).toBe('unverified');
  });

  test('corroboration requires independent support', () => {
    expect(deriveStatus([check('completeness', 'pass'), check('duplicate_scan', 'pass')], 1)).toBe('unverified');
    expect(deriveStatus([check('completeness', 'pass'), check('signal_corroboration', 'pass')], 0.8)).toBe(
      'corroborated',
    );
    expect(deriveStatus([check('live_weather', 'pass')], 0.5)).toBe('unverified');
  });
});
