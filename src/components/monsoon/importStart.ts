import { NEW_IMPORT_JOB, type ImportJob } from "./ImportPanel";

/**
 * What "Import contacts" in the desktop header opens: the import already under way, untouched, or a
 * fresh one when there is none. Starting afresh over a running import would lose what it has saved.
 */
export function keepOrStartImport(job: ImportJob | null): ImportJob {
  return job ?? { ...NEW_IMPORT_JOB };
}
