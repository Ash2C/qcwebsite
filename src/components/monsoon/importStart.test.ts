import { describe, expect, it } from "vitest";
import { NEW_IMPORT_JOB } from "./ImportPanel";
import { keepOrStartImport } from "./importStart";

describe("keepOrStartImport", () => {
  it("starts a fresh import when there is none", () => {
    const job = keepOrStartImport(null);
    expect(job).toEqual(NEW_IMPORT_JOB);
    expect(job).not.toBe(NEW_IMPORT_JOB);
  });

  it("keeps an import that is already under way, untouched", () => {
    const running = { ...NEW_IMPORT_JOB, step: "progress" as const, importId: "imp-1", fileName: "contacts.csv" };
    expect(keepOrStartImport(running)).toBe(running);
  });
});
