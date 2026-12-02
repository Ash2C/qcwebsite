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
    expect(sha(generateSetupScript(vocabulary))).toMatchInlineSnapshot(`"2767b679cea7574480e3bd18db471f65779d271fb80e506ad95d1d5d6112fae7"`);
  });

  it("generateSetupScript with a named login and a password (the host command)", () => {
    expect(sha(generateSetupScript({ ...vocabulary, roleName: "monsoon_app", password: PASSWORD }))).toMatchInlineSnapshot(`"a3c2d5aa60b143c23c7b8eb51437f15beda9b74ee32cac59d1189d5f1e7d8024"`);
    expect(sha(generateSetupScript({ ...vocabulary, roleName: "monsoon_app_w3", password: PASSWORD }))).toMatchInlineSnapshot(`"ec94d67676e1173a3ca454bbba415c3cadd32fb71f5e3e9ab8c528b765214b4e"`);
  });

  it("generateSetupScript with an empty vocabulary", () => {
    expect(sha(generateSetupScript({ stages: [], roles: [], owners: [] }))).toMatchInlineSnapshot(`"d88b8ae17685ae8f736e86569cf58f72c2b482d655c3304a87d36a3dc8e30c4f"`);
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
