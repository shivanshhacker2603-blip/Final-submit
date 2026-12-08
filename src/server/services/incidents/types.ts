import type { ActionRepository } from '../../db/actions.repository';
import type { AuditRepository } from '../../db/audit.repository';
import type { IncidentRepository } from '../../db/incidents.repository';
import type { SignalRepository } from '../../db/signals.repository';
import type { Dispatcher } from '../dispatch';
import type { WeatherChecker } from '../weather';

/** Collaborators the operator-facing incident operations share. */
export interface IncidentServiceDeps {
  incidents: IncidentRepository;
  actions: ActionRepository;
  signals: SignalRepository;
  audit: AuditRepository;
  weather: WeatherChecker;
  weatherEnabled: boolean;
  geminiConfigured: boolean;
  dispatcher: Dispatcher;
  now: () => Date;
}
