import type { ReactElement } from 'react';
import type { IncidentDetail } from '../../src/shared/schemas';
import { formatCount, severityLabel } from '../lib/format';
import { Alert, Card } from './ui';

/**
 * Read-only presentation of what the pipeline understood. Kept separate from the
 * page so the incident route stays about orchestration (loading, decisions,
 * refresh) rather than layout.
 */
export function IncidentFactsCard({ incident }: { incident: IncidentDetail }): ReactElement {
  return (
    <Card title="Extracted facts" description="What the intake pipeline understood, and what is still unknown.">
      <dl className="fact-grid">
        <div>
          <dt>Location</dt>
          <dd>{incident.locationText}</dd>
        </div>
        <div>
          <dt>Region</dt>
          <dd>{incident.region ?? 'not resolved'}</dd>
        </div>
        <div>
          <dt>People affected</dt>
          <dd>{incident.peopleAffected === null ? 'unknown' : formatCount(incident.peopleAffected)}</dd>
        </div>
        <div>
          <dt>Severity</dt>
          <dd>{severityLabel(incident.severity)}</dd>
        </div>
        <div>
          <dt>Coordinates</dt>
          <dd>
            {incident.latitude !== null && incident.longitude !== null
              ? `${incident.latitude.toFixed(3)}, ${incident.longitude.toFixed(3)}`
              : 'not available'}
          </dd>
        </div>
        <div>
          <dt>Extraction engine</dt>
          <dd>{incident.engine === 'gemini' ? 'Gemini' : 'Rule-based fallback'}</dd>
        </div>
      </dl>

      {incident.engineNote ? (
        <Alert tone="warning" title="Extraction note">
          {incident.engineNote}
        </Alert>
      ) : null}

      {incident.photoEvidence ? (
        <figure className="photo-preview">
          <img
            src={`/api/incidents/${encodeURIComponent(incident.id)}/evidence/photo`}
            alt="Scene submitted by the reporter, retained for verification"
            width={320}
            height={200}
          />
          <figcaption className="muted">
            Retained preview from the reporter. Full-resolution uploads are not stored, access is limited to signed-in
            operators, and the preview is purged by the evidence-retention policy.
          </figcaption>
        </figure>
      ) : null}

      {incident.sourceType === 'photo' && incident.rawText.trim().length === 0 && !incident.photoEvidence ? (
        <Alert tone="info" title="Photo-only report">
          No preview was retained for this report, so the extracted facts above and a callback to the reporter are the
          evidence available for verification.
        </Alert>
      ) : null}

      <div className="tag-groups">
        <TagGroup title="Vulnerable people" values={incident.vulnerableGroups} />
        <TagGroup title="Needs" values={incident.needs} />
        <TagGroup title="Hazards" values={incident.hazards} />
        <TagGroup title="Still unknown" values={incident.missingInfo} />
      </div>

      <details className="disclosure">
        <summary>Original report text (restricted view)</summary>
        <blockquote className="raw-report">{incident.rawText || 'No written description was supplied.'}</blockquote>
        <p className="muted">Contact details are redacted in any briefing generated from this report.</p>
      </details>
    </Card>
  );
}

function TagGroup({ title, values }: { title: string; values: string[] }): ReactElement | null {
  if (values.length === 0) return null;
  return (
    <div>
      <h3>{title}</h3>
      <ul className="tag-list">
        {values.map((value) => (
          <li key={value} className="tag">
            {value}
          </li>
        ))}
      </ul>
    </div>
  );
}
