import { describe, expect, it } from "vitest";
import { nameMatches, namesInTitle } from "./todoNames";

describe("namesInTitle", () => {
  it("finds a full name inside the text", () => {
    expect(namesInTitle("Call Sarah Lin about the deck")).toEqual(["Call Sarah Lin", "Sarah Lin"]);
    expect(namesInTitle("Remember to call Sarah Lin")).toEqual(["Sarah Lin"]);
  });
  it("finds a first name, and reads a possessive as the name", () => {
    expect(namesInTitle("Send Sarah the numbers")).toEqual(["Send Sarah", "Sarah"]);
    expect(namesInTitle("Please send Sarah the numbers")).toEqual(["Sarah"]);
    expect(namesInTitle("Review Sarah's deck")).toEqual(["Review Sarah", "Sarah"]);
  });
  it("does not count the word that only opens the sentence", () => {
    expect(namesInTitle("Call the bank")).toEqual([]);
    expect(namesInTitle("Send it. Then call the bank")).toEqual([]);
  });
  it("counts a name that opens the sentence when it runs to two words or more", () => {
    expect(namesInTitle("Sarah Lin wants the numbers")).toEqual(["Sarah Lin", "Lin"]);
  });
  it("leaves out days, months and I", () => {
    expect(namesInTitle("Call the bank on Friday in March, I think")).toEqual([]);
  });
  it("gives the longest name first, each once, three at most", () => {
    expect(namesInTitle("Introduce Sarah to David Chen and remind Sarah")).toEqual(["Introduce Sarah", "David Chen", "Sarah"]);
    expect(namesInTitle("Ask Ann, Bob, Cy and Dee")).toHaveLength(3);
  });
  it("finds nothing in text typed without capitals", () => {
    expect(namesInTitle("call sarah about the deck")).toEqual([]);
  });
});

describe("nameMatches", () => {
  it("matches whole words only, in any case", () => {
    expect(nameMatches("Sarah Lin", "sarah")).toBe(true);
    expect(nameMatches("Sarah Lin", "Sarah Lin")).toBe(true);
    expect(nameMatches("Sarah Lin", "Sara")).toBe(false);
    expect(nameMatches("Sarah Lin", "Sarah Chen")).toBe(false);
  });
});
