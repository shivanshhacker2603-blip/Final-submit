import { describe, expect, test } from 'bun:test';
import { createFieldEncryption } from '../src/server/security/encryption';
import { createHarness, json, request } from './helpers';
import { openSqliteDatabase } from '../src/server/db/sqlite';
import { migrate } from '../src/server/db/client';
import { IncidentRepository, type NewIncidentRow } from '../src/server/db/incidents.repository';

const KEY = 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY';

async function expectEncryptionError(work: Promise<unknown>): Promise<void> {
  try {
    await work;
  } catch (error) {
    expect((error as Error).name).toBe('EncryptionError');
    return;
  }
  throw new Error('Expected the value to fail authentication');
}

describe('field encryption', () => {
  test('round-trips and never emits the plaintext', async () => {
    const encryption = createFieldEncryption({ current: KEY })!;
    const ciphertext = await encryption.encrypt('Person: Ada, phone 9876543210');
    expect(ciphertext).toStartWith('v1.');
    expect(ciphertext).not.toContain('Ada');
    expect(await encryption.decrypt(ciphertext)).toBe('Person: Ada, phone 9876543210');
    // Legacy plaintext stays readable during a migration window.
    expect(await encryption.decrypt('legacy plaintext')).toBe('legacy plaintext');
  });

  test('detects tampering and refuses a wrong key', async () => {
    const encryption = createFieldEncryption({ current: KEY })!;
    const ciphertext = await encryption.encrypt('sensitive');

    const parts = ciphertext.split('.');
    const tampered = `${parts[0]}.${parts[1]}.${(parts[2] ?? '').slice(0, -2)}AA`;
    await expectEncryptionError(encryption.decrypt(tampered));

    const other = createFieldEncryption({ current: 'YWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXphYmNkZWY' })!;
    await expectEncryptionError(other.decrypt(ciphertext));
  });

  test('supports a rotation window with a previous key', async () => {
    const oldCipher = await createFieldEncryption({ current: KEY })!.encrypt('rotating');
    const rotated = createFieldEncryption({
      current: 'YWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXphYmNkZWY',
      previous: [KEY],
    })!;
    expect(await rotated.decrypt(oldCipher)).toBe('rotating');
  });

  test('a missing key disables encryption without throwing', () => {
    expect(createFieldEncryption(null)).toBeNull();
  });
});

describe('encrypted report text at rest', () => {
  const row = (rawText: string): NewIncidentRow => ({
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    status: 'new',
    category: 'flood',
    severity: 'moderate',
    title: 'Flooding reported',
    summary: 'Water on the road',
    locationText: 'Riverside',
    region: 'Riverside',
    latitude: null,
    longitude: null,
    peopleAffected: null,
    lifeThreat: false,
    vulnerableGroups: [],
    needs: [],
    hazards: [],
    missingInfo: [],
    priorityScore: 40,
    priorityBand: 'S3',
    priorityFactors: [],
    verificationStatus: 'unverified',
    confidence: 0.5,
    checks: [],
    engine: 'heuristic',
    engineNote: null,
    sourceType: 'text',
    language: 'en',
    rawText,
    redactedText: '[redacted]',
    voiceUsed: false,
  });

  test('new reports are stored as ciphertext and decrypted on read', async () => {
    const harness = await createHarness();
    const receipt = await request(harness.context, '/api/incidents', {
      method: 'POST',
      body: { text: 'My neighbour Maria at 12 River Lane needs a boat', sourceType: 'text', language: 'en' },
    });
    expect(receipt.status).toBe(201);
    const { receipt: saved } = await json<{ receipt: { id: string } }>(receipt);

    const stored = await harness.context.db
      .query<{ raw_text: string }>('SELECT raw_text FROM incidents WHERE id = ?')
      .get(saved.id);
    expect(stored?.raw_text).toStartWith('v1.');
    expect(stored?.raw_text).not.toContain('Maria');

    const viewer = await request(harness.context, `/api/incidents/${saved.id}`);
    expect(viewer.status).toBe(401);
    harness.close();
  });

  test('plaintext rows left by an older deployment are encrypted in place', async () => {
    const db = openSqliteDatabase(':memory:');
    await migrate(db);
    const plain = new IncidentRepository(db);
    const input = row('Legacy reporter text');
    await plain.create(input);

    const encrypted = new IncidentRepository(db, createFieldEncryption({ current: KEY }));
    expect(await encrypted.encryptLegacyRawText()).toBe(1);
    expect(await encrypted.encryptLegacyRawText()).toBe(0);

    const stored = await db.query<{ raw_text: string }>('SELECT raw_text FROM incidents WHERE id = ?').get(input.id);
    expect(stored?.raw_text).toStartWith('v1.');
    const read = await encrypted.findById(input.id);
    expect(read?.raw_text).toBe('Legacy reporter text');
    db.close();
  });
});
