import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { Button, Field, Steps, Status } from "@/components/ui/WorkspaceUI";

test("native actions, named inputs and non-colour state", () => {
  expect(renderToStaticMarkup(createElement(Button, { children: "Save" }))).toContain('type="button"');
  expect(renderToStaticMarkup(createElement(Field, { label: "Name", name: "name" }))).toContain("Name");
  expect(renderToStaticMarkup(createElement(Steps, { step: 2 }))).toContain('aria-current="step"');
  expect(renderToStaticMarkup(createElement(Status, { children: "Awaiting return" }))).toContain("Awaiting return");
});
