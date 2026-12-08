/**
 * Creates the bootstrap operator and a small, clearly-labelled demo dataset.
 *
 * Demo incidents are produced by the *real* intake pipeline (with the offline
 * extractor, so no credits are spent), which means the seeded rows are
 * indistinguishable in shape from production rows.
 *
 * Usage:
 *   bun run seed
 *   SEED_OPERATOR_EMAIL=me@org.org SEED_OPERATOR_PASSWORD='a-strong-password' bun run seed
 */
import { randomBytes } from 'node:crypto';
import { loadConfig } from '../src/server/config';
import { migrate } from '../src/server/db/client';
import { openSqliteDatabase } from '../src/server/db/sqlite';
import { IncidentRepository } from '../src/server/db/incidents.repository';
import { ActionRepository } from '../src/server/db/actions.repository';
import { SignalRepository } from '../src/server/db/signals.repository';
import { UserRepository } from '../src/server/db/users.repository';
import { AuditRepository } from '../src/server/db/audit.repository';
import { ResponderRepository } from '../src/server/db/responders.repository';
import { createExtractor } from '../src/server/ai/extractor';
import { createWeatherChecker } from '../src/server/services/weather';
import { intakeReport } from '../src/server/services/intake';
import { hashPassword } from '../src/server/auth/password';
import { createFieldEncryption } from '../src/server/security/encryption';

const config = loadConfig();
const db = openSqliteDatabase(config.databasePath);
await migrate(db);

const now = (): Date => new Date();
const users = new UserRepository(db);
const encryption = createFieldEncryption(
  config.dataEncryptionKey ? { current: config.dataEncryptionKey, previous: config.previousEncryptionKeys } : null,
);
const incidents = new IncidentRepository(db, encryption);
const actions = new ActionRepository(db);
const signals = new SignalRepository(db);
const audit = new AuditRepository(db);
const responders = new ResponderRepository(db);

// --- operator -------------------------------------------------------------
const email = (process.env.SEED_OPERATOR_EMAIL?.trim() || 'coordinator@lifeline.local').toLowerCase();
const providedPassword = process.env.SEED_OPERATOR_PASSWORD?.trim();
const generatedPassword = !providedPassword;
const password = providedPassword || randomBytes(9).toString('base64url');
if (password.length < 12) {
  throw new Error('SEED_OPERATOR_PASSWORD must be at least 12 characters');
}
const displayName = process.env.SEED_OPERATOR_NAME?.trim() || 'Duty Coordinator';

const existingUser = await users.findByEmail(email);
if (existingUser) {
  console.log(`Operator already exists: ${email} (password unchanged)`);
} else {
  await users.create({
    id: crypto.randomUUID(),
    email,
    displayName,
    passwordHash: await hashPassword(password),
    role: 'coordinator',
    createdAt: now().toISOString(),
  });
  console.log('Operator created:');
  console.log(`  email:    ${email}`);
  console.log(`  password: ${password}`);
  if (generatedPassword) {
    console.log('  (generated — copy it now, it is not stored anywhere in plain text)');
  }
}

// --- demo signals ---------------------------------------------------------
const existingSignals = await signals.count('1970-01-01T00:00:00.000Z');
if (existingSignals === 0) {
  const demoSignals = [
    {
      kind: 'weather' as const,
      headline: 'Red alert: heavy rainfall across coastal Tamil Nadu',
      body: 'Regional meteorological centre forecasts 120 mm rainfall in 24 hours with localized flooding.',
      area: 'Chennai Tamil Nadu',
      category: 'flood' as const,
      severity: 'critical' as const,
      sourceName: 'Regional Meteorological Centre',
    },
    {
      kind: 'traffic' as const,
      headline: 'Adyar bridge closed to heavy vehicles',
      body: 'Police have closed the bridge after water crossed the warning mark.',
      area: 'Adyar Chennai',
      category: 'traffic' as const,
      severity: 'high' as const,
      sourceName: 'City Traffic Police',
    },
    {
      kind: 'news' as const,
      headline: 'Municipal pumps deployed in Guwahati low-lying wards',
      body: 'Ward 12 and 14 report knee-deep water after overnight discharge.',
      area: 'Guwahati Assam',
      category: 'flood' as const,
      severity: 'moderate' as const,
      sourceName: 'Municipal Corporation',
    },
    {
      kind: 'field' as const,
      headline: 'Partner team reports false alarm at Patna market',
      body: 'All clear — no fire at the market; smoke came from a controlled rubbish burn.',
      area: 'Patna Bihar',
      category: 'fire' as const,
      severity: 'low' as const,
      sourceName: 'Partner field team',
    },
  ];

  for (const signal of demoSignals) {
    await signals.create(
      {
        id: crypto.randomUUID(),
        ...signal,
        sourceUrl: null,
        observedAt: new Date(now().getTime() - 45 * 60 * 1000).toISOString(),
      },
      now().toISOString(),
    );
  }
  console.log(`Demo signals inserted: ${demoSignals.length}`);
} else {
  console.log(`Signals already present (${existingSignals}); skipping demo signals`);
}

// --- demo incidents -------------------------------------------------------
const incidentCount = (await db.query<{ count: number }>('SELECT COUNT(*) AS count FROM incidents').get())?.count ?? 0;
if (incidentCount > 0) {
  console.log(`Incidents already present (${incidentCount}); skipping demo incidents`);
} else {
  const intakeDeps = {
    db,
    incidents,
    actions,
    signals,
    audit,
    extractor: createExtractor({ gemini: null }),
    weather: createWeatherChecker({ enabled: false, timeoutMs: 1000 }),
    weatherEnabled: false,
    now,
  };

  const reports = [
    {
      sourceType: 'text' as const,
      voiceUsed: false,
      language: 'en',
      text: 'URGENT pls help my uncle and 3 kids are stuck on the first floor near Adyar bridge Chennai, water is rising fast and phone battery is dying. We need a boat and drinking water. My number is 9876543210.',
    },
    {
      sourceType: 'voice' as const,
      voiceUsed: true,
      language: 'en',
      text: 'Calling from Guwahati ward 12, the whole lane is flooded, my mother is bedridden and we cannot move her. Need medical help and a wheelchair accessible vehicle.',
    },
    {
      sourceType: 'text' as const,
      voiceUsed: false,
      language: 'en',
      text: 'There is smoke coming from the market area in Patna, people are saying a cylinder exploded near the vegetable stalls.',
    },
    {
      sourceType: 'text' as const,
      voiceUsed: false,
      language: 'en',
      text: 'Power has been out in our colony since this morning, transformer is sparking and children are studying for exams.',
    },
  ];

  let created = 0;
  for (const report of reports) {
    await intakeReport(report, intakeDeps, `seed:${email}`);
    created += 1;
  }
  console.log(`Demo incidents created through the real intake pipeline: ${created}`);
}

// --- sample responder directory -------------------------------------------
// These are *training records*, never invented real services: names are
// prefixed, contacts are absent, and verification_status is 'sample'.
const existingResponders = await responders.list({ limit: 1 });
if (existingResponders.length === 0) {
  const samples = [
    {
      name: 'Sample — Riverside search and rescue cell',
      organization: 'Lifeline Bridge demo dataset',
      category: 'water_rescue' as const,
      region: 'Demo region — Chennai',
      capabilities: ['boat rescue', 'water evacuation'],
      notes: 'Training record. Not a real unit and not contactable.',
    },
    {
      name: 'Sample — District medical response desk',
      organization: 'Lifeline Bridge demo dataset',
      category: 'medical' as const,
      region: 'Demo region — Chennai',
      capabilities: ['triage', 'ambulance coordination'],
      notes: 'Training record. Not a real service and not contactable.',
    },
    {
      name: 'Sample — Emergency shelter coordination',
      organization: 'Lifeline Bridge demo dataset',
      category: 'shelter' as const,
      region: 'Demo region — Guwahati',
      capabilities: ['temporary shelter', 'family reunification'],
      notes: 'Training record. Not a real shelter and not contactable.',
    },
    {
      name: 'Sample — Utility restoration liaison',
      organization: 'Lifeline Bridge demo dataset',
      category: 'utilities' as const,
      region: 'Demo region — Patna',
      capabilities: ['power restoration', 'water supply'],
      notes: 'Training record. Not a real utility and not contactable.',
    },
  ];

  for (const sample of samples) {
    await responders.create(
      {
        ...sample,
        verificationStatus: 'sample' as const,
        availability: 'unknown' as const,
      },
      'seed:demo',
      now().toISOString(),
    );
  }
  console.log(`Sample responder records created: ${samples.length} (marked 'sample'; see README)`);
}

db.close();
console.log('\nNext: bun run dev  (or bun run build && bun run start)');
