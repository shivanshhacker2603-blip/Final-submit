import { SIGNAL_CORROBORATION_WINDOW_HOURS, type CheckOutcome, type SignalRelation } from '../../../shared/constants';
import type { AssessmentCheck, Extraction, SignalRecord } from '../../../shared/schemas';
import type { AssessmentDeps, SignalLinkInput } from './deps';
import { ALL_CLEAR, WEATHER_SENSITIVE } from './rules';
import { areasOverlap, areaTextFor, hoursAgo } from './text';

interface SignalAssessment {
  check: AssessmentCheck;
  links: SignalLinkInput[];
}

/**
 * Signals count as independent evidence only when a connector ingested them.
 * An operator may record a bulletin, but they are also the person triaging the
 * report, so their own entry must never be the proof that confirms it: it is
 * linked as context and left out of the pass/fail decision.
 *
 * Contradiction keeps the same rule, because an operator-entered "all clear" is
 * equally self-referential. Genuine external counter-evidence still fails the
 * report; everything else is surfaced for the human reviewer.
 */
function relationFor(
  signal: SignalRecord,
  conflicting: SignalRecord[],
  corroborating: SignalRecord[],
): { relation: SignalRelation; note: string } {
  if (conflicting.includes(signal)) {
    return {
      relation: 'conflicts',
      note: `${signal.sourceName} indicates no active incident at this area.`,
    };
  }
  if (corroborating.includes(signal)) {
    return {
      relation: 'corroborates',
      note: `${signal.sourceName} reports ${signal.category ?? signal.kind} at the same area.`,
    };
  }
  if (signal.origin === 'operator') {
    return {
      relation: 'context',
      note: `${signal.sourceName} is operator-entered, so it is context rather than independent corroboration.`,
    };
  }
  return { relation: 'context', note: `Related ${signal.kind} signal in the same area.` };
}

export async function buildSignalCorroborationCheck(
  extraction: Extraction,
  deps: AssessmentDeps,
): Promise<SignalAssessment> {
  const sinceSignals = hoursAgo(deps.now(), SIGNAL_CORROBORATION_WINDOW_HOURS);
  const areaText = areaTextFor(extraction);
  const relatedSignals = (await deps.signals.listRecent(sinceSignals, 100)).filter(
    (signal) => areasOverlap(signal.area, areaText) || areasOverlap(signal.headline, areaText),
  );

  const independent = relatedSignals.filter((signal) => signal.origin === 'connector');
  const links: SignalLinkInput[] = [];
  let outcome: CheckOutcome = 'unavailable';
  let detail = 'No independent signal covers this location yet.';

  if (relatedSignals.length > 0) {
    const conflictingSignals = independent.filter(
      (signal) => ALL_CLEAR.test(signal.body) && (signal.category === extraction.category || signal.category === null),
    );

    const corroborating = independent.filter(
      (signal) =>
        !conflictingSignals.includes(signal) &&
        (signal.category === extraction.category ||
          (signal.kind === 'weather' && WEATHER_SENSITIVE.has(extraction.category)) ||
          (signal.category === null && signal.severity === 'critical')),
    );

    for (const signal of relatedSignals) {
      links.push({ signalId: signal.id, ...relationFor(signal, conflictingSignals, corroborating) });
    }

    if (conflictingSignals.length > 0) {
      outcome = 'fail';
      detail = `${conflictingSignals.length} signal(s) contradict this report: ${conflictingSignals
        .map((signal) => `"${signal.headline}" (${signal.sourceName})`)
        .join('; ')}.`;
    } else if (corroborating.length > 0) {
      outcome = 'pass';
      detail = `${corroborating.length} independent signal(s) corroborate: ${corroborating
        .map((signal) => `${signal.sourceName} — ${signal.headline}`)
        .join('; ')}.`;
    } else {
      const operatorOnly = relatedSignals.length - independent.length;
      outcome = 'warn';
      detail =
        independent.length === 0
          ? `${operatorOnly} operator-entered signal(s) mention this area, but operator entries are not independent evidence.`
          : `${independent.length} external signal(s) found but none confirms this category.`;
    }
  }

  return {
    check: { id: 'signal_corroboration', label: 'Independent corroboration', outcome, detail },
    links,
  };
}
