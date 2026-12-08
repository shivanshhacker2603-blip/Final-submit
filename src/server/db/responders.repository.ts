import type { Db } from './client';
import type { ResponderAvailability, ResponderCategory, ResponderVerificationStatus } from '../../shared/constants';
import type { ResponderCreateInput, ResponderQuery, ResponderUpdateInput } from '../../shared/schemas';
import type { ResponderRecord } from '../../shared/schemas';

export interface ResponderRow {
  id: string;
  name: string;
  name_key: string;
  organization: string;
  category: ResponderCategory;
  region: string;
  region_key: string;
  locality: string | null;
  contact_phone: string | null;
  contact_email: string | null;
  capabilities: string;
  verification_status: ResponderVerificationStatus;
  verification_source_url: string | null;
  verified_at: string | null;
  verified_by: string | null;
  availability: ResponderAvailability;
  availability_source: string | null;
  notes: string;
  created_at: string;
  updated_at: string;
  created_by: string;
}

const normalize = (value: string): string => value.trim().toLowerCase();

export function toResponderRecord(row: ResponderRow): ResponderRecord {
  let capabilities: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.capabilities);
    if (Array.isArray(parsed)) capabilities = parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    capabilities = [];
  }
  return {
    id: row.id,
    name: row.name,
    organization: row.organization,
    category: row.category,
    region: row.region,
    locality: row.locality,
    contactPhone: row.contact_phone,
    contactEmail: row.contact_email,
    capabilities,
    verificationStatus: row.verification_status,
    verificationSourceUrl: row.verification_source_url,
    verifiedAt: row.verified_at,
    verifiedBy: row.verified_by,
    availability: row.availability,
    availabilitySource: row.availability_source,
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Responder directory.
 *
 * Duplicate prevention is the `(name_key, region_key)` unique index, not a
 * read-then-insert check, so two coordinators adding the same entry concurrently
 * still produce one row. Availability is stored with its source and defaults to
 * `unknown`: the directory never guesses whether a service is open.
 */
export class ResponderRepository {
  constructor(private readonly db: Db) {}

  async list(filter: ResponderQuery): Promise<ResponderRecord[]> {
    const conditions: string[] = [];
    const params: (string | number)[] = [];

    if (filter.q) {
      conditions.push("(name LIKE ? ESCAPE '\\' OR organization LIKE ? ESCAPE '\\' OR region LIKE ? ESCAPE '\\')");
      const pattern = `%${filter.q.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
      params.push(pattern, pattern, pattern);
    }
    if (filter.category) {
      conditions.push('category = ?');
      params.push(filter.category);
    }
    if (filter.region) {
      conditions.push('region_key = ?');
      params.push(normalize(filter.region));
    }
    if (filter.verification) {
      conditions.push('verification_status = ?');
      params.push(filter.verification);
    }

    const rows = await this.db
      .query<ResponderRow>(
        `SELECT * FROM responders
         ${conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''}
         ORDER BY CASE verification_status WHEN 'verified' THEN 0 WHEN 'unverified' THEN 1 ELSE 2 END,
                  name COLLATE NOCASE ASC
         LIMIT ?`,
      )
      .all(...params, filter.limit);
    return rows.map(toResponderRecord);
  }

  async findById(id: string): Promise<ResponderRecord | null> {
    const row = await this.db.query<ResponderRow>('SELECT * FROM responders WHERE id = ?').get(id);
    return row ? toResponderRecord(row) : null;
  }

  async create(
    input: Omit<ResponderCreateInput, 'verificationStatus'> & { verificationStatus: ResponderVerificationStatus },
    actor: string,
    at: string,
  ): Promise<ResponderRecord> {
    const id = crypto.randomUUID();
    const verified = input.verificationStatus === 'verified';
    await this.db
      .query(
        `INSERT INTO responders (
           id, name, name_key, organization, category, region, region_key, locality,
           contact_phone, contact_email, capabilities, verification_status,
           verification_source_url, verified_at, verified_by, availability,
           availability_source, notes, created_at, updated_at, created_by
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        normalize(input.name),
        input.organization,
        input.category,
        input.region,
        normalize(input.region),
        input.locality ?? null,
        input.contactPhone ?? null,
        input.contactEmail ?? null,
        JSON.stringify(input.capabilities),
        input.verificationStatus,
        input.verificationSourceUrl ?? null,
        verified ? at : null,
        verified ? actor : null,
        input.availability,
        input.availabilitySource ?? null,
        input.notes,
        at,
        at,
        actor,
      );
    return (await this.findById(id))!;
  }

  async update(id: string, patch: ResponderUpdateInput, actor: string, at: string): Promise<ResponderRecord | null> {
    const existing = await this.findById(id);
    if (!existing) return null;

    const merged = {
      name: patch.name ?? existing.name,
      organization: patch.organization ?? existing.organization,
      category: patch.category ?? existing.category,
      region: patch.region ?? existing.region,
      locality: patch.locality ?? existing.locality,
      contactPhone: patch.contactPhone ?? existing.contactPhone,
      contactEmail: patch.contactEmail ?? existing.contactEmail,
      capabilities: patch.capabilities ?? existing.capabilities,
      verificationStatus: patch.verificationStatus ?? existing.verificationStatus,
      verificationSourceUrl: patch.verificationSourceUrl ?? existing.verificationSourceUrl,
      availability: patch.availability ?? existing.availability,
      availabilitySource: patch.availabilitySource ?? existing.availabilitySource,
      notes: patch.notes ?? existing.notes,
    };

    if (merged.verificationStatus === 'verified' && !merged.verificationSourceUrl) {
      throw new Error('A verified responder needs a source URL');
    }
    if (merged.availability !== 'unknown' && !merged.availabilitySource) {
      throw new Error('Availability needs a named source');
    }
    // A sample row stays sample unless an administrator explicitly replaces it
    // with a verified/unverified record; the directory never silently promotes
    // training data to operational data.
    if (existing.verificationStatus === 'sample' && merged.verificationStatus === 'verified') {
      throw new Error('Sample records cannot be marked verified; create a real entry instead');
    }

    const verified = merged.verificationStatus === 'verified';
    await this.db
      .query(
        `UPDATE responders SET
           name = ?, name_key = ?, organization = ?, category = ?, region = ?, region_key = ?,
           locality = ?, contact_phone = ?, contact_email = ?, capabilities = ?,
           verification_status = ?, verification_source_url = ?, verified_at = ?, verified_by = ?,
           availability = ?, availability_source = ?, notes = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        merged.name,
        normalize(merged.name),
        merged.organization,
        merged.category,
        merged.region,
        normalize(merged.region),
        merged.locality,
        merged.contactPhone,
        merged.contactEmail,
        JSON.stringify(merged.capabilities),
        merged.verificationStatus,
        merged.verificationSourceUrl,
        verified ? (existing.verificationStatus === 'verified' ? existing.verifiedAt : at) : null,
        verified ? (existing.verificationStatus === 'verified' ? existing.verifiedBy : actor) : null,
        merged.availability,
        merged.availabilitySource,
        merged.notes,
        at,
        id,
      );
    return this.findById(id);
  }
}
