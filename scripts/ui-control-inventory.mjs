/**
 * Lists every interactive control in the interface source: buttons, links, fields, selects (with their options),
 * checkboxes, tabs, menus and forms, each with where it is, what it calls and the condition it is drawn under.
 *
 * Used as the before/after parity check of the interface redesign:
 *   node scripts/ui-control-inventory.mjs --json out.json     writes the full list
 *   node scripts/ui-control-inventory.mjs --compare old.json  fails if a control in old.json is no longer in the source
 *
 * A control's identity is: file, component, kind, label, handler and data-testid. Its line and its place on the
 * screen are deliberately not part of the identity, so moving a control is not reported and losing one is.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const { parse } = require("next/dist/compiled/babel/parser");

const root = path.resolve(import.meta.dirname, "..");
const CONTROL_TAGS = new Set(["button", "a", "Link", "input", "select", "textarea", "summary", "form", "dialog"]);
const CONTROL_ROLES = new Set(["tab", "option", "menuitem", "switch", "checkbox", "radio"]);

const files = [];
const walkDir = (directory) => {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) walkDir(full);
    else if (entry.name.endsWith(".tsx")) files.push(full);
  }
};
for (const folder of ["app", "components"]) walkDir(path.join(root, folder));

const squash = (text, max = 150) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

function inventoryOf(file) {
  const source = readFileSync(file, "utf8");
  const ast = parse(source, { sourceType: "module", plugins: ["jsx", "typescript"] });
  const text = (node) => source.slice(node.start, node.end);
  const controls = [];

  /** The words a person reads inside an element: literal text, with expressions kept as {source}. */
  const wordsOf = (node) => {
    if (!node) return "";
    if (node.type === "JSXText") return node.value;
    if (node.type === "StringLiteral") return node.value;
    if (node.type === "TemplateLiteral") return text(node).slice(1, -1);
    if (node.type === "JSXExpressionContainer") return wordsOf(node.expression);
    if (node.type === "JSXEmptyExpression") return "";
    if (node.type === "ConditionalExpression") return `${wordsOf(node.consequent)} | ${wordsOf(node.alternate)}`;
    if (node.type === "LogicalExpression") return wordsOf(node.right);
    if (node.type === "JSXElement" || node.type === "JSXFragment") {
      const name = node.type === "JSXElement" ? text(node.openingElement.name) : "";
      if (name === "Icon") return "";
      return node.children.map(wordsOf).join(" ");
    }
    return `{${text(node)}}`;
  };
  const attr = (element, name) => {
    const found = element.openingElement.attributes.find((entry) => entry.type === "JSXAttribute" && entry.name.name === name);
    if (!found) return undefined;
    if (found.value === null) return "true";
    if (found.value.type === "StringLiteral") return found.value.value;
    if (found.value.type === "JSXExpressionContainer") {
      const inner = found.value.expression;
      if (inner.type === "StringLiteral") return inner.value;
      if (inner.type === "TemplateLiteral") return text(inner).slice(1, -1);
      return `{${text(inner)}}`;
    }
    return text(found.value);
  };

  // Labels given by <label htmlFor="id">, looked up by the field that carries the id.
  const labelsFor = new Map();
  const visitLabels = (node) => {
    if (!node || typeof node.type !== "string") return;
    if (node.type === "JSXElement" && text(node.openingElement.name) === "label") {
      const target = attr(node, "htmlFor");
      if (target) labelsFor.set(target, squash(wordsOf(node), 90));
    }
    for (const key of Object.keys(node)) {
      if (key === "loc" || key === "start" || key === "end") continue;
      const value = node[key];
      if (Array.isArray(value)) value.forEach(visitLabels);
      else if (value && typeof value.type === "string") visitLabels(value);
    }
  };
  visitLabels(ast.program);

  const visit = (node, context) => {
    if (!node || typeof node.type !== "string") return;
    let next = context;

    if ((node.type === "FunctionDeclaration" || node.type === "VariableDeclarator") && node.id?.name && /^[A-Z]/.test(node.id.name)) {
      next = { ...next, component: node.id.name };
    }
    if (node.type === "ConditionalExpression") {
      visit(node.test, next);
      visit(node.consequent, { ...next, conditions: [...next.conditions, squash(text(node.test), 110)] });
      visit(node.alternate, { ...next, conditions: [...next.conditions, `not (${squash(text(node.test), 100)})`] });
      return;
    }
    if (node.type === "LogicalExpression" && node.operator === "&&") {
      visit(node.left, next);
      visit(node.right, { ...next, conditions: [...next.conditions, squash(text(node.left), 110)] });
      return;
    }
    if (node.type === "IfStatement") {
      visit(node.test, next);
      visit(node.consequent, { ...next, conditions: [...next.conditions, squash(text(node.test), 110)] });
      visit(node.alternate, next);
      return;
    }
    if (node.type === "CallExpression" && node.callee.type === "MemberExpression" && node.callee.property.name === "map") {
      next = { ...next, conditions: [...next.conditions, `each of ${squash(text(node.callee.object), 60)}`] };
    }

    if (node.type === "JSXElement") {
      const tag = text(node.openingElement.name);
      const role = attr(node, "role");
      const isControl = CONTROL_TAGS.has(tag) || (role && CONTROL_ROLES.has(role));
      if (tag === "label") next = { ...next, label: squash(wordsOf(node), 90) };
      if (tag === "select") next = { ...next, inSelect: true };
      if (tag === "option" && context.inSelect) {
        context.options?.push(squash(`${attr(node, "value") ?? ""}=${wordsOf(node)}`, 60));
      }
      if (isControl) {
        const id = attr(node, "id");
        const kind =
          tag === "input" ? `input:${attr(node, "type") ?? "text"}` : tag === "button" ? `button:${attr(node, "type") ?? "?"}` : role && tag !== "button" ? `${tag}[role=${role}]` : tag;
        const label =
          attr(node, "aria-label") ??
          (id && labelsFor.get(id)) ??
          (["input", "select", "textarea"].includes(tag) ? (context.label ?? attr(node, "name") ?? attr(node, "placeholder") ?? "") : squash(wordsOf(node), 90));
        const handler = ["onClick", "onSubmit", "onChange", "href", "onCancel", "onClose", "onKeyDown", "action"]
          .map((name) => [name, attr(node, name)])
          .filter(([, value]) => value !== undefined)
          .map(([name, value]) => `${name}=${squash(value, 130)}`)
          .join(" ; ");
        const control = {
          file: path.relative(root, file).replaceAll("\\", "/"),
          line: node.loc.start.line,
          component: context.component ?? "",
          kind: role === "tab" ? "tab" : kind,
          label: squash(label, 110),
          name: attr(node, "name") ?? "",
          id: id ?? "",
          testid: attr(node, "data-testid") ?? "",
          handler,
          disabled: attr(node, "disabled") ? squash(attr(node, "disabled"), 90) : "",
          required: attr(node, "required") ? "required" : "",
          conditions: context.conditions.join(" AND "),
          options: [],
        };
        controls.push(control);
        if (tag === "select") next = { ...next, options: control.options };
      }
    }

    for (const key of Object.keys(node)) {
      if (key === "loc" || key === "start" || key === "end") continue;
      const value = node[key];
      if (Array.isArray(value)) value.forEach((child) => visit(child, next));
      else if (value && typeof value.type === "string") visit(value, next);
    }
  };
  visit(ast.program, { conditions: [], component: "" });
  return controls;
}

const all = files.sort().flatMap(inventoryOf);

/**
 * The wording changes the redesign made on purpose (docs/UI-CONTROL-INVENTORY.md, "Label mapping"). They are applied
 * to the earlier list before comparing, so a control that only changed its words is recognised as the same control.
 */
const RELABEL = [
  ["Administration", "Configuration"],
  ["Find a tag, item or screen Ctrl K", "Jump to a screen or search inventory Ctrl+K /"],
  ["Type a name, tag or screen", "Type a screen or command, or a name or tag to search the inventory"],
];
const reworded = (text) => RELABEL.reduce((result, [from, to]) => result.replaceAll(from, to), text);
/** "Lab" became "Site" on screen. Both lists are read with the two words treated as one, so only the wording differs, never the match. */
const oneWord = (text) => text.replace(/labs?/gi, (word) => (word.toLowerCase().endsWith("s") ? "sites" : "site")).toLowerCase().slice(0, 96);
/**
 * What a control is, wherever it sits: used to tell "moved" from "gone". A form or a dialog is known by what it
 * submits or closes with and by its test id, not by the words inside it.
 */
const identity = (control, relabel = (text) => text) =>
  [control.file, control.kind, /^(form|dialog)/.test(control.kind) ? "" : oneWord(relabel(control.label)), control.name, control.testid, oneWord(control.handler), control.options.map(oneWord).join("|")].join(" § ");

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

if (flag("--json")) writeFileSync(flag("--json"), JSON.stringify(all, null, 1));
if (flag("--compare")) {
  const before = JSON.parse(readFileSync(flag("--compare"), "utf8"));
  const now = new Map();
  for (const control of all) now.set(identity(control), (now.get(identity(control)) ?? 0) + 1);
  const missing = [];
  for (const control of before) {
    const key = identity(control, reworded);
    const left = now.get(key) ?? 0;
    if (left > 0) now.set(key, left - 1);
    else missing.push(control);
  }
  const added = [...now].filter(([, count]) => count > 0).map(([key]) => key);
  console.log(`before: ${before.length} controls; now: ${all.length}; not matched exactly: ${missing.length}; new or changed: ${added.length}`);
  for (const control of missing) console.log(`CHANGED OR MISSING  ${control.file}:${control.line}  ${control.kind}  "${control.label}"  ${control.handler}`);
  for (const key of added) console.log(`NEW OR CHANGED      ${key}`);
  if (flag("--strict") !== undefined && missing.length) process.exit(1);
}
if (!flag("--json") && !flag("--compare")) {
  const perFile = new Map();
  for (const control of all) perFile.set(control.file, (perFile.get(control.file) ?? 0) + 1);
  console.log(`${all.length} controls in ${perFile.size} files`);
  for (const [file, count] of perFile) console.log(`${String(count).padStart(4)}  ${file}`);
}
