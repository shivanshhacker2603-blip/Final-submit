/**
 * A unique-constraint failure is the database signalling a lost race, not a
 * corrupt state. Both SQLite and D1 report it in the message (D1 prefixes it
 * with `D1_ERROR:`), so one matcher covers the Bun server, tests and the Worker.
 */
export function isUniqueViolation(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /unique constraint failed|constraint failed: unique/i.test(message);
}
