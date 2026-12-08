import { describe, expect, test } from 'bun:test';
import type { IncidentRow } from '../src/server/db/incidents.repository';
import { toExtraction, toIncidentDetail, toIncidentSummary } from '../src/server/services/incident-mapper';

/**
 * The row → domain mappers are the only place that knows the database column
 * names. These tests pin the two directions an incident is rebuilt from: the API
 * summary shape and the extraction re-analysis runs on.
 */

function row(overrides: Partial<IncidentRow> = {}): IncidentRow {
  return {
    id: 'incident-1',
    created_at: '2026-06-01T09:00:00.000Z',
    updated_at: '2026-06-01T09:05:00.000Z',
    status: 'new',
    category: 'flood',
    severity: 'critical',
    title: 'Flood water rising near Adyar bridge',
    summary: 'Three children trapped on the first floor near Adyar bridge.',
    location_text: 'Adyar, Chennai',
    region: 'Tamil Nadu, India',
    latitude: 13.08,
    longitude: 80.27,
    people_affected: 3,
    life_threat: 1,
    vulnerable_groups: '["children"]',
    needs: '["rescue","boat"]',
    hazards: '["rising water"]',
    missing_info: '[]',
    priority_score: 89,
    priority_band: 'S1',
    priority_factors: '[{"label":"critical severity","points":45}]',
    verification_status: 'corroborated',
    confidence: 0.82,
    checks: '[{"id":"completeness","label":"Report completeness","outcome":"pass","detail":"All stated."}]',
    engine: 'gemini',
    engine_note: null,
    source_type: 'text',
    language: 'en',
    raw_text: 'Water is rising near the Adyar bridge.',
    redacted_text: 'Water is rising near the Adyar bridge.',
    voice_used: 0,
    photo_thumb: null,
    photo_thumb_mime: null,
    photo_retained_at: null,
    ...overrides,
  };
}

describe('toIncidentSummary', () => {
  test('maps snake_case columns to the API contract', () => {
    const summary = toIncidentSummary(row());
    expect(summary.id).toBe('incident-1');
    expect(summary.createdAt).toBe('2026-06-01T09:00:00.000Z');
    expect(summary.locationText).toBe('Adyar, Chennai');
    expect(summary.peopleAffected).toBe(3);
    expect(summary.vulnerableGroups).toEqual(['children']);
    expect(summary.priorityFactors).toEqual([{ label: 'critical severity', points: 45 }]);
    expect(summary.checks[0]?.id).toBe('completeness');
  });

  test('defaults related collections when none are supplied', () => {
    const summary = toIncidentSummary(row());
    expect(summary.actions).toEqual([]);
    expect(summary.signalLinks).toEqual([]);
  });

  test('detail adds the raw text without changing the summary fields', () => {
    const detail = toIncidentDetail(row(), [], []);
    expect(detail.rawText).toBe('Water is rising near the Adyar bridge.');
    expect(detail.title).toBe('Flood water rising near Adyar bridge');
  });
});

describe('toExtraction', () => {
  test('rebuilds the facts intake persisted', () => {
    const extraction = toExtraction(row());
    expect(extraction.category).toBe('flood');
    expect(extraction.severity).toBe('critical');
    expect(extraction.lifeThreat).toBe(true);
    expect(extraction.peopleAffected).toBe(3);
    expect(extraction.needs).toEqual(['rescue', 'boat']);
    expect(extraction.location).toEqual({
      text: 'Adyar, Chennai',
      region: 'Tamil Nadu, India',
      latitude: 13.08,
      longitude: 80.27,
    });
  });

  test('omits optional location parts instead of emitting undefined keys', () => {
    const extraction = toExtraction(row({ region: null, latitude: null, longitude: null }));
    expect(extraction.location).toEqual({ text: 'Adyar, Chennai' });
    expect(Object.keys(extraction.location)).toEqual(['text']);
  });

  test('treats a zero life_threat column as no immediate danger', () => {
    expect(toExtraction(row({ life_threat: 0 })).lifeThreat).toBe(false);
  });

  test('splits empty JSON arrays into empty facts', () => {
    const extraction = toExtraction(row({ missing_info: '[]', hazards: '[]' }));
    expect(extraction.missingInfo).toEqual([]);
    expect(extraction.hazards).toEqual([]);
  });
});
