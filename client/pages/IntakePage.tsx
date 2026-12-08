import { useState, type ReactElement } from 'react';
import { LIMITS } from '../../src/shared/constants';
import type { IntakeReceipt } from '../../src/shared/schemas';
import { ApiError, api, type ReportDraft } from '../lib/api';
import { useDictation } from '../lib/useDictation';
import { usePhotoAttachment } from '../lib/usePhotoAttachment';
import { Alert, Button, Card, Field } from '../components/ui';
import { IntakeReceiptCard } from '../components/IntakeReceipt';

export function IntakePage({ signedIn }: { signedIn: boolean }): ReactElement {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<IntakeReceipt | null>(null);
  const attachment = usePhotoAttachment();
  const photo = attachment.photo;

  const dictation = useDictation((transcript) => {
    setText((current) => `${current}${current && !current.endsWith(' ') ? ' ' : ''}${transcript}`);
  });

  const reset = (): void => {
    setReceipt(null);
    setText('');
    attachment.reset();
    setError(null);
    dictation.reset();
  };

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const payload: ReportDraft = {
        text: text.trim(),
        sourceType: photo ? 'photo' : dictation.used ? 'voice' : 'text',
        voiceUsed: dictation.used,
        language: 'en',
        ...(photo ? { photo: { mimeType: photo.mimeType, dataBase64: photo.base64 } } : {}),
        ...(photo?.thumbnail ? { photoThumbnail: photo.thumbnail } : {}),
      };

      const result = await api.submitReport(payload);
      setReceipt(result.receipt);
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? cause.message
          : 'The report could not be submitted. Check your connection and try again.',
      );
    } finally {
      setBusy(false);
    }
  };

  if (receipt) {
    return <IntakeReceiptCard receipt={receipt} signedIn={signedIn} onReset={reset} />;
  }

  const canSubmit = Boolean(photo) || text.trim().length >= 8;

  return (
    <div className="stack intake">
      <header className="page-heading">
        <div>
          <p className="eyebrow">Public report intake</p>
          <h1>Tell us what is happening</h1>
          <p className="page-heading__lede">
            Write it in your own words — messy is fine. Add a photo or dictate it. We turn it into a structured report,
            check it against other sources, and put it in front of a coordinator.
          </p>
        </div>
      </header>

      <Alert tone="warning" title="This is not an emergency line">
        If someone is in immediate danger, call your local emergency number first. This form is for coordinating
        community response.
      </Alert>

      {error ? (
        <Alert tone="danger" title="Report not submitted">
          {error}
        </Alert>
      ) : null}

      <Card title="Your report" description="Nothing is sent to responders automatically; a person reviews it first.">
        <div className="field">
          <label htmlFor="report-text">
            What is happening?{' '}
            <span className="field__required" aria-hidden="true">
              *
            </span>
          </label>
          <p className="field__hint" id="report-text-hint">
            Include where it is, how many people are affected, and what is needed most. Do not include ID numbers.
          </p>
          <textarea
            id="report-text"
            rows={7}
            maxLength={LIMITS.maxReportTextLength}
            value={text}
            aria-describedby="report-text-hint report-text-counter"
            onChange={(event) => setText(event.target.value)}
            placeholder="e.g. Water is rising near the Adyar bridge, my uncle and three kids are stuck on the first floor. We need a boat."
          />
          <p className="counter" id="report-text-counter">
            {text.length} / {LIMITS.maxReportTextLength} characters
          </p>
        </div>

        <div className="input-row">
          <Button
            variant={dictation.state === 'listening' ? 'danger' : 'secondary'}
            onClick={dictation.toggle}
            aria-pressed={dictation.state === 'listening'}
          >
            {dictation.state === 'listening' ? 'Stop dictation' : 'Dictate instead'}
          </Button>
          <span className="muted" aria-live="polite">
            {dictation.state === 'listening'
              ? 'Listening… speak clearly, then press stop.'
              : 'Voice input uses your browser’s speech recognition; nothing is recorded by this app.'}
          </span>
        </div>
        {dictation.error ? (
          <p className="field__hint" role="alert">
            {dictation.error}
          </p>
        ) : null}

        <hr className="divider" />

        <Field
          label="Photo (optional)"
          htmlFor="report-photo"
          hint="JPEG, PNG or WebP up to 4 MB. The full photo is not stored; a small preview may be kept for coordinator review and deleted after the retention period."
          error={attachment.error ?? undefined}
        >
          <input
            id="report-photo"
            type="file"
            accept={LIMITS.allowedPhotoTypes.join(',')}
            capture="environment"
            onChange={attachment.onFileChange}
          />
        </Field>

        {photo ? (
          <div className="photo-preview">
            <img src={photo.dataUrl} alt="Preview of what you selected" width={320} height={200} />
            <div>
              <p>{photo.name}</p>
              <Button variant="ghost" onClick={attachment.clear}>
                Remove photo
              </Button>
            </div>
          </div>
        ) : null}

        <div className="button-row button-row--end">
          <a className="btn btn--ghost" href={signedIn ? '#/incidents' : '#/login'}>
            Cancel
          </a>
          <Button variant="primary" busy={busy} disabled={!canSubmit} onClick={() => void submit()}>
            Submit report
          </Button>
        </div>
        {!canSubmit ? (
          <p className="muted">Add a short description (at least 8 characters) or a photo to continue.</p>
        ) : null}
      </Card>

      <Card title="What happens next">
        <ol className="steps">
          <li>
            <strong>Structured extraction.</strong> Names, places and needs are pulled out of your words into a strict
            schema; unreadable details are marked unknown rather than guessed.
          </li>
          <li>
            <strong>Independent checks.</strong> The report is compared with weather, traffic and partner signals for
            the same area. Contradictions are shown, not hidden.
          </li>
          <li>
            <strong>Human approval.</strong> A coordinator reviews the evidence and approves, blocks or escalates each
            proposed action. Every decision is logged.
          </li>
        </ol>
      </Card>
    </div>
  );
}
