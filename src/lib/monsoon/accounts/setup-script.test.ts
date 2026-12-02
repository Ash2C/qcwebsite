// Pins the script existing customers were given (schema public, login monsoon_app): the SHA-256 of
// each output was taken before the schema parameter was added and must never change.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { generateSetupScript, loginAndPoliciesScript, setupStatements } from "./setup-script";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

const vocabulary = {
  stages: [
    { key: "uncontacted", ord: 0, label: "Uncontacted", terminal: false },
    { key: "contacted", ord: 1, label: "Contacted", terminal: false },
    { key: "client", ord: 2, label: "Client", terminal: true },
  ],
  roles: [
    { key: "investor", label: "Investor" },
    { key: "desk", label: "O'Brien Desk" },
  ],
  owners: [{ key: "VF", name: "Pat O'Brien" }],
};
const PASSWORD = "fixed-test-password-0123456789";

describe("the setup script for existing callers does not change by a byte", () => {
  it("generateSetupScript with the default login", () => {
    expect(sha(generateSetupScript(vocabulary))).toMatchInlineSnapshot(`"7f1c378d3a1f751b29c93eaf3bc1c974e6a19436e393e4ef5e0d23944cda7743"`);
  });

  it("generateSetupScript with a named login and a password (the host command)", () => {
    expect(sha(generateSetupScript({ ...vocabulary, roleName: "monsoon_app", password: PASSWORD }))).toMatchInlineSnapshot(`"0a0a8f1a787ab8c836f96de80621db056f82afed174d05cfac79bac27e9e6927"`);
    expect(sha(generateSetupScript({ ...vocabulary, roleName: "monsoon_app_w3", password: PASSWORD }))).toMatchInlineSnapshot(`"8f2637d4c3dd7278e5d2446f356eccfc07d748d5e979a96becbccc29f97a349a"`);
  });

  it("generateSetupScript with an empty vocabulary", () => {
    expect(sha(generateSetupScript({ stages: [], roles: [], owners: [] }))).toMatchInlineSnapshot(`"a892a53a5bdb2d6080d17de31de0d5b0486d98053705ea3d3ff389f191f03450"`);
  });

  it("naming the schema public is the same as not naming one", () => {
    expect(generateSetupScript({ ...vocabulary, schema: "public" })).toBe(generateSetupScript(vocabulary));
    expect(loginAndPoliciesScript("monsoon_app", "public")).toBe(loginAndPoliciesScript());
  });

  it("loginAndPoliciesScript", () => {
    expect(sha(loginAndPoliciesScript())).toMatchInlineSnapshot(`"d4a5ed5dc4a51fc0ed0f3c76167d40faadd15bc47e78a0c9396cc57ebabf5900"`);
    expect(sha(loginAndPoliciesScript("monsoon_app_w3"))).toMatchInlineSnapshot(`"8fbe51a1edc9e25a5bd5c44745092504cf6f6ddfad080bc57e598a0e0aba64a0"`);
  });
});

describe("the setup script for a named schema (the shared database)", () => {
  const SCHEMA = "c_0b9d2a476a3e4c1f9d552f7a3c1e8b10";
  const ROLE = "monsoon_c_0b9d2a476a3e4c1f9d552f7a3c1e8b10";

  it("grants the login USAGE on its own schema and never on public", () => {
    const script = generateSetupScript({ ...vocabulary, roleName: ROLE, password: PASSWORD, schema: SCHEMA });
    expect(script).toContain(`GRANT USAGE ON SCHEMA ${SCHEMA} TO ${ROLE};`);
    expect(script).not.toMatch(/SCHEMA public/i);
    expect(script).not.toContain("monsoon_app");
  });

  it("setupStatements is the script without its BEGIN and COMMIT", () => {
    const v = { ...vocabulary, roleName: ROLE, password: PASSWORD, schema: SCHEMA };
    expect(`BEGIN;\n\n${setupStatements(v)}\n\nCOMMIT;\n`).toBe(generateSetupScript(v));
    expect(setupStatements(v)).not.toMatch(/^\s*(BEGIN|COMMIT);/m);
  });

  it("refuses a schema name that is not a plain lower-case identifier", () => {
    for (const schema of ["", "Public", "c-1", "c_1; DROP SCHEMA public", 'c"x', "c x", "1c", "a".repeat(64), "pg_catalog", "information_schema"]) {
      expect(() => generateSetupScript({ ...vocabulary, schema }), schema).toThrow("invalid schema name");
      expect(() => loginAndPoliciesScript("monsoon_app", schema), schema).toThrow("invalid schema name");
    }
  });
});
