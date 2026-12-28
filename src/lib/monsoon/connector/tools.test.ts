import { describe, expect, it } from "vitest";
import { fakeAccount } from "../testing/account";
import { listTools, READ_NAMES } from "./tools";

const TEN = [
  "find_contacts",
  "get_contact",
  "get_person",
  "list_pipeline",
  "pipeline_summary",
  "chase_list",
  "search_notes",
  "recent_activity",
  "list_todos",
  "list_added_todos",
];

const account = fakeAccount({
  pipelines: [
    { key: "zeroone", label: "Zero One", defaultRole: "investor", connected: true },
    { key: "traxo", label: "Traxo", defaultRole: "investor", connected: true },
    { key: "later", label: "Later", defaultRole: "investor", connected: false },
  ],
});

describe("connector tool list", () => {
  it("listTools names exactly list_pipelines plus the ten", () => {
    expect(listTools(account).map((t) => t.name)).toEqual(["list_pipelines", ...TEN]);
    expect([...READ_NAMES].sort()).toEqual([...TEN].sort());
  });

  it("no listed name starts with propose_, show_ or search_meeting", () => {
    for (const t of listTools(account)) expect(t.name).not.toMatch(/^(propose_|show_|search_meeting)/);
  });

  it("every tool is marked readOnlyHint", () => {
    for (const t of listTools(account)) {
      expect(t.annotations).toEqual({ readOnlyHint: true, openWorldHint: false });
      expect(t.description.endsWith("Read-only. Ids come from earlier results.")).toBe(true);
    }
  });

  it("says the stage, role and owner filters take keys from list_pipelines", () => {
    let seen = 0;
    for (const t of listTools(account)) {
      const { properties } = t.inputSchema as { properties: Record<string, { description: string }> };
      for (const name of ["stage", "role", "owner"]) {
        if (!properties[name]) continue;
        seen++;
        expect(properties[name].description).toContain("key from list_pipelines");
      }
    }
    expect(seen).toBe(4); // list_pipeline's three and chase_list's owner
  });

  it("asks for the pipeline, naming only connected ones, and requires it when there are several", () => {
    const get = listTools(account).find((t) => t.name === "get_contact")!;
    const schema = get.inputSchema as { properties: Record<string, { description: string }>; required: string[] };
    expect(schema.required).toEqual(["member_id", "pipeline"]);
    expect(schema.properties.pipeline.description).toContain("zeroone (Zero One), traxo (Traxo)");
    expect(schema.properties.pipeline.description).not.toContain("later");

    const one = listTools(fakeAccount()).find((t) => t.name === "get_contact")!;
    expect((one.inputSchema as { required: string[] }).required).toEqual(["member_id"]);
  });
});
