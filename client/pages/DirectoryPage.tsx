import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import type { ResponderRecord } from '../../src/shared/schemas';
import { RESPONDER_CATEGORIES, type ResponderCategory } from '../../src/shared/constants';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/useAuth';
import { Alert, Badge, Button, Card, EmptyState, ErrorState, Field, LoadingState } from '../components/ui';

const CATEGORY_LABELS: Record<ResponderCategory, string> = {
  fire: 'Fire',
  medical: 'Medical',
  police: 'Police',
  water_rescue: 'Water rescue',
  shelter: 'Shelter',
  logistics: 'Logistics',
  utilities: 'Utilities',
  other: 'Other',
};

const VERIFICATION_TONE = {
  verified: 'success',
  unverified: 'warning',
  sample: 'info',
} as const;

/**
 * Responder directory.
 *
 * Every row states how it was verified and when; availability is only shown when
 * an entry carries a named source. Sample rows are labelled as such everywhere,
 * so demo data can never be mistaken for a real service.
 */
export function DirectoryPage(): ReactElement {
  const { user } = useAuth();
  const [items, setItems] = useState<ResponderRecord[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [category, setCategory] = useState<'' | ResponderCategory>('');
  const [region, setRegion] = useState('');
  const [verification, setVerification] = useState<'' | 'verified' | 'unverified' | 'sample'>('');
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (q.trim()) params.set('q', q.trim());
    if (category) params.set('category', category);
    if (region.trim()) params.set('region', region.trim());
    if (verification) params.set('verification', verification);

    api
      .listResponders(params, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setItems(result.items);
        setState('ready');
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : 'The directory could not be loaded.');
        setState('error');
      });
    return () => controller.abort();
  }, [q, category, region, verification, reloadKey]);

  const hasSample = items.some((item) => item.verificationStatus === 'sample');

  return (
    <div className="stack">
      <header className="page-heading">
        <div>
          <p className="eyebrow">Responder directory</p>
          <h1>Who can act on this incident?</h1>
          <p className="page-heading__lede">
            Verified contact details for the services an operator can route an approved action to. Availability is never
            guessed: it is shown only when an entry carries a named source, and sample records are labelled.
          </p>
        </div>
      </header>

      <Card title="Find a responder" description="Search by name, organisation or region.">
        <form
          className="directory-filters"
          onSubmit={(event) => {
            event.preventDefault();
            setState('loading');
            setReloadKey((key) => key + 1);
          }}
        >
          <Field label="Search" htmlFor="responder-q">
            <input id="responder-q" value={q} onChange={(event) => setQ(event.target.value)} />
          </Field>
          <Field label="Category" htmlFor="responder-category">
            <select
              id="responder-category"
              value={category}
              onChange={(event) => setCategory(event.target.value as '' | ResponderCategory)}
            >
              <option value="">All categories</option>
              {RESPONDER_CATEGORIES.map((value) => (
                <option key={value} value={value}>
                  {CATEGORY_LABELS[value]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Region" htmlFor="responder-region">
            <input id="responder-region" value={region} onChange={(event) => setRegion(event.target.value)} />
          </Field>
          <Field label="Verification" htmlFor="responder-verification">
            <select
              id="responder-verification"
              value={verification}
              onChange={(event) => setVerification(event.target.value as typeof verification)}
            >
              <option value="">Any status</option>
              <option value="verified">Verified</option>
              <option value="unverified">Unverified</option>
              <option value="sample">Sample / training</option>
            </select>
          </Field>
          <Button type="submit" variant="secondary">
            Apply filters
          </Button>
        </form>
      </Card>

      {hasSample ? (
        <Alert tone="info" title="Sample records are present">
          Rows marked <strong>Sample</strong> are training data. They are not real services; do not call the details
          shown.
        </Alert>
      ) : null}

      {state === 'loading' ? <LoadingState label="Loading the directory…" /> : null}
      {state === 'error' ? (
        <ErrorState
          message={error}
          onRetry={() => {
            setState('loading');
            setReloadKey((key) => key + 1);
          }}
        />
      ) : null}
      {state === 'ready' && items.length === 0 ? (
        <EmptyState
          title="No responders match"
          description="Adjust the filters, or ask a coordinator to add a verified entry with a source URL."
        />
      ) : null}

      {items.length > 0 ? (
        <Card title={`${items.length} responder${items.length === 1 ? '' : 's'}`}>
          <ul className="directory-list">
            {items.map((responder) => (
              <li key={responder.id} className="directory-list__item">
                <div className="directory-list__head">
                  <h3>{responder.name}</h3>
                  <Badge tone={VERIFICATION_TONE[responder.verificationStatus]}>
                    {responder.verificationStatus === 'sample' ? 'Sample / training' : responder.verificationStatus}
                  </Badge>
                </div>
                <p className="muted">
                  {responder.organization} · {CATEGORY_LABELS[responder.category]} · {responder.region}
                  {responder.locality ? ` (${responder.locality})` : ''}
                </p>
                <dl className="meta-grid">
                  <div>
                    <dt>Contact</dt>
                    <dd>{responder.contactPhone ?? responder.contactEmail ?? 'No public contact recorded'}</dd>
                  </div>
                  <div>
                    <dt>Availability</dt>
                    <dd>
                      {responder.availability === 'unknown'
                        ? 'Unknown — no trustworthy source'
                        : `${responder.availability} (source: ${responder.availabilitySource})`}
                    </dd>
                  </div>
                  <div>
                    <dt>Verification</dt>
                    <dd>
                      {responder.verificationSourceUrl ? (
                        <a href={responder.verificationSourceUrl} rel="noreferrer noopener" target="_blank">
                          Source
                        </a>
                      ) : (
                        'No source recorded'
                      )}
                      {responder.verifiedAt ? ` · ${responder.verifiedAt.slice(0, 10)}` : ''}
                    </dd>
                  </div>
                  <div>
                    <dt>Last updated</dt>
                    <dd>{responder.updatedAt.slice(0, 10)}</dd>
                  </div>
                </dl>
                {responder.capabilities.length > 0 ? (
                  <p className="muted">Capabilities: {responder.capabilities.join(', ')}</p>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {user?.role === 'coordinator' ? <ResponderForm onSaved={() => setReloadKey((key) => key + 1)} /> : null}
    </div>
  );
}

/** Coordinator-only administration; the API enforces the same role and CSRF rules. */
function ResponderForm({ onSaved }: { onSaved: () => void }): ReactElement {
  const [name, setName] = useState('');
  const [organization, setOrganization] = useState('');
  const [category, setCategory] = useState<ResponderCategory>('shelter');
  const [region, setRegion] = useState('');
  const [phone, setPhone] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [verified, setVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setFields({});
    try {
      await api.createResponder({
        name,
        organization,
        category,
        region,
        ...(phone ? { contactPhone: phone } : {}),
        ...(sourceUrl ? { verificationSourceUrl: sourceUrl } : {}),
        verificationStatus: verified ? 'verified' : 'unverified',
      });
      setName('');
      setOrganization('');
      setRegion('');
      setPhone('');
      setSourceUrl('');
      setVerified(false);
      onSaved();
    } catch (cause) {
      if (cause instanceof ApiError) {
        setError(cause.message);
        setFields(cause.fields);
      } else {
        setError('The entry could not be saved.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title="Add a responder"
      description="Verified entries need a source URL. Do not record availability without a source."
    >
      <form onSubmit={(event) => void submit(event)} noValidate className="form-grid">
        {error ? (
          <Alert tone="danger" title="Not saved">
            {error}
          </Alert>
        ) : null}
        <Field label="Name" htmlFor="responder-name" error={fields.name} required>
          <input id="responder-name" value={name} onChange={(event) => setName(event.target.value)} required />
        </Field>
        <Field label="Organisation" htmlFor="responder-org" error={fields.organization} required>
          <input
            id="responder-org"
            value={organization}
            onChange={(event) => setOrganization(event.target.value)}
            required
          />
        </Field>
        <Field label="Category" htmlFor="responder-new-category">
          <select
            id="responder-new-category"
            value={category}
            onChange={(event) => setCategory(event.target.value as ResponderCategory)}
          >
            {RESPONDER_CATEGORIES.map((value) => (
              <option key={value} value={value}>
                {CATEGORY_LABELS[value]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Region" htmlFor="responder-new-region" error={fields.region} required>
          <input
            id="responder-new-region"
            value={region}
            onChange={(event) => setRegion(event.target.value)}
            required
          />
        </Field>
        <Field label="Phone (optional)" htmlFor="responder-phone" error={fields.contactPhone}>
          <input id="responder-phone" value={phone} onChange={(event) => setPhone(event.target.value)} />
        </Field>
        <Field
          label="Source URL (required when verified)"
          htmlFor="responder-source"
          error={fields.verificationSourceUrl}
        >
          <input
            id="responder-source"
            type="url"
            value={sourceUrl}
            onChange={(event) => setSourceUrl(event.target.value)}
          />
        </Field>
        <label className="checkbox">
          <input type="checkbox" checked={verified} onChange={(event) => setVerified(event.target.checked)} />I have
          checked this entry against the source
        </label>
        <Button type="submit" variant="primary" busy={busy}>
          Add responder
        </Button>
      </form>
    </Card>
  );
}
