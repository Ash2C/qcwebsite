import { describe, expect, it } from "vitest";
import { foreignName, MAX_DRIVE_FILE, offerable } from "./choose";
import type { DriveFile } from "./client";

const CRM = ["Joe Marlowe", "Marlowe Capital", "Falcon Group", "Fahad Falcon", "Alder Capital", "Harbour Capital", "Lena Fischer", "Müller & Søn", "BlackRock", "March Partners", "4711 Holdings", "GIC", "联想集团", "王小明", "김민수"];
const OWN = ["Vincent Fernandez", "Traxo Capital", "Traxo"];
const JOE = { name: "Joe Marlowe", company: "Marlowe Capital" };
const foreign = (name: string, contact: Parameters<typeof foreignName>[1] = JOE, crm = CRM) => foreignName(name, contact, crm, OWN);

describe("foreignName", () => {
  it("knows another contact's company, and not the contact's own", () => {
    expect(foreign("Traxo_Capital_Introduction_Falcon.pdf")).toBe(true);
    expect(foreign("Traxo_Capital_Introduction_Falcon.pdf", { name: "Sara Haddad", company: "Falcon Group" })).toBe(false);
    expect(foreign("Traxo_Capital_Introduction_Falcon.pdf", null)).toBe(true);
  });

  it("a name stays a name however many in the CRM have it", () => {
    const crm = ["Falcon Group", "Fahad Falcon", "Sara Falcon", "Amy Wong", "Ben Wong", "Cy Wong", "王小明", "王小明集团", "王小明基金"];
    for (const name of ["Traxo Falcon.pdf", "Wong deck.pdf", "Deck 王小明.pdf"]) expect(foreign(name, JOE, crm), name).toBe(true);
    expect(foreign("Traxo Falcon.pdf", { name: "Sara Haddad", company: "Falcon Group" }, crm)).toBe(false);
  });

  it.each([
    ["Traxo Capital Introduction (23 Dec 2026).pdf"], ["Traxo Fund Terms.pdf"], ["Asset Management Partners.pdf"], ["Global Investments Company.pdf"], ["Ventures Holding Groups.pdf"],
  ])("%s has business words only, which are nobody's", (name) => {
    const crm = ["Alder Capital", "Lion Fund", "Oak Asset Management", "Global Investments Ltd", "Pine Partners", "Elm Company", "Ash Ventures", "Fir Holding", "Yew Groups"];
    for (const contact of [JOE, { name: "Li Na", company: null }, null]) expect(foreignName(name, contact, crm, ["Traxo"])).toBe(false);
  });

  it.each([
    ["FALCON-deck.pdf"], ["Deck for Muller.pdf"], ["Deck for Mu\u0308ller.pdf"], ["TraxoFalcon.pdf"], ["TRAXOFalconDeck.pdf"], ["Falcon2026.pdf"], ["Falcon's terms.pdf"], ["Black_Rock.pdf"], ["Terms Fischer & Marlowe.pdf"],
    ["联想集团介绍.pdf"], ["联想.pdf"], ["Deck 王小明 v2.pdf"], ["김민수.pdf"],
  ])("%s is foreign", (name) => expect(foreign(name)).toBe(true));

  it.each([
    ["Traxo deck final version.pdf"], ["Pitch presentation draft copy March 2026.pdf"], ["4711.pdf"], ["Traxo 2026.pdf"], ["Vincent intro.pdf"], ["Introduction Marlowe.pdf"], ["公司介绍.pdf"], [""],
  ])("%s is not", (name) => expect(foreign(name)).toBe(false));

  it("matches the contact's own Chinese name as a part of the file's", () => {
    expect(foreign("联想集团介绍.pdf", { name: "Li", company: "联想集团" })).toBe(false);
    expect(foreign("联想.pdf", { name: "Li", company: "联想集团" })).toBe(false);
  });

  it.each([
    ["Jorgensen deck.pdf", "Jørgensen Holding"], ["Jørgensen deck.pdf", "Jorgensen Holding"], ["Terms Wojcik-Malecki.pdf", "Adam Małecki"], ["Strasser.pdf", "Lena Straßer"],
  ])("%s is foreign next to %s", (name, inCrm) => {
    expect(foreign(name, JOE, [inCrm])).toBe(true);
    expect(foreign(name, { name: inCrm, company: "Wojcik" }, [inCrm])).toBe(false);
  });

});

describe("offerable", () => {
  const file = (name: string, day = "2026-12-01", over: Partial<DriveFile> = {}): DriveFile => ({
    id: `${name} ${day}`, name, mimeType: "application/pdf", size: 10, modifiedTime: `${day}T10:00:00.000Z`, url: "", ...over,
  });
  const names = (files: DriveFile[]) => offerable(files, JOE, CRM, OWN).map((f) => f.name);

  it("drops foreign names, backups, types that cannot go along and files over the limit", () => {
    expect(MAX_DRIVE_FILE).toBe(10 * 1024 * 1024);
    expect(
      names([
        file("Falcon.pdf"), file("Deck.bak.pdf"), file("Deck.zip"), file("Slides.pdf", "2026-12-01", { mimeType: "application/vnd.google-apps.presentation" }),
        file("Large.pdf", "2026-12-01", { size: MAX_DRIVE_FILE + 1 }), file("Just.pdf", "2026-12-01", { size: MAX_DRIVE_FILE }),
      ]),
    ).toEqual(["Just.pdf"]);
  });

  it("gives the newest first, and a PDF before other types of the same name", () => {
    expect(names([file("Old.pdf", "2026-11-01"), file("Deck.pdf", "2026-12-02"), file("deck.pptx", "2026-12-20"), file("Terms.docx", "2026-12-10")])).toEqual([
      "Deck.pdf", "deck.pptx", "Terms.docx", "Old.pdf",
    ]);
  });
});
