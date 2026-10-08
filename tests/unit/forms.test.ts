import path from "node:path";
import { describe, expect, test } from "vitest";
import { checkProject, checkSource } from "../../scripts/check-forms";

describe("R1: forms can always be submitted", () => {
  test("the checker catches a form whose only button is type=button", () => {
    const problems = checkSource("bad.tsx", `<form onSubmit={save}><input /><button type="button">Save</button></form>`);
    expect(problems.map((p) => p.problem)).toEqual(['form has no <button type="submit">']);
  });

  test("the checker catches a button that relies on the default type", () => {
    const problems = checkSource("bad.tsx", `<div><button onClick={go}>Go</button></div>`);
    expect(problems.map((p) => p.problem)).toEqual(["button has no explicit type"]);
  });

  test("the checker accepts a form with an explicit submit button", () => {
    expect(checkSource("ok.tsx", `<form><button type="submit" className="x">Save</button></form>`)).toEqual([]);
  });

  test("every form in the application has a submit button and every button an explicit type", () => {
    expect(checkProject(path.resolve(import.meta.dirname, "../.."))).toEqual([]);
  });
});
