/**
 * Shared contract registry.
 *
 * The contracts are split by domain (validation primitives, extraction, intake,
 * signals, authentication, incident operations and response shapes) so a module
 * can import only the slice it owns. This file preserves the historical
 * `shared/schemas` import path, so no caller changes and there is exactly one
 * authoritative definition per contract.
 */
export * from './auth';
export * from './common';
export * from './dispatch';
export * from './extraction';
export * from './incidents';
export * from './intake';
export * from './mfa';
export * from './responders';
export * from './responses';
export * from './signals';
export type { PriorityFactor } from '../priority';
