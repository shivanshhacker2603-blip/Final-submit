import { fetchGdacs } from './gdacs';
import { fetchTfl } from './tfl';
import type { LiveFeed } from './types';

/** The production feed set. Tests inject their own feeds into the synchroniser. */
export const LIVE_FEEDS: readonly LiveFeed[] = [
  { id: 'gdacs', label: 'GDACS humanitarian alerts', load: fetchGdacs },
  { id: 'tfl', label: 'Transport for London road disruptions', load: fetchTfl },
];
