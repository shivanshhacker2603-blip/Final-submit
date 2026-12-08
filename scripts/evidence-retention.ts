/**
 * Evidence retention.
 *
 * Retained report previews are personal data, so they must not live forever.
 * This purge removes previews older than EVIDENCE_RETENTION_DAYS (default 30)
 * while leaving the incident, its text and its audit trail intact.
 *
 *   bun run evidence:purge
 *
 * Locally it targets the configured SQLite database. In production the Worker
 * owns the D1 binding; schedule the same `IncidentRepository.purgePhotoEvidenceBefore`
 * call from a Worker cron trigger rather than copying this script's SQL.
 */
import { loadConfig } from '../src/server/config';
import { IncidentRepository } from '../src/server/db/incidents.repository';
import { openSqliteDatabase } from '../src/server/db/sqlite';

const config = loadConfig();
const cutoff = new Date(Date.now() - config.evidenceRetentionDays * 24 * 60 * 60 * 1000).toISOString();

const db = openSqliteDatabase(config.databasePath);
try {
  const purged = await new IncidentRepository(db).purgePhotoEvidenceBefore(cutoff);
  console.log(
    `Evidence retention: purged ${purged} preview(s) older than ${config.evidenceRetentionDays} days (cutoff ${cutoff}).`,
  );
} finally {
  db.close();
}
