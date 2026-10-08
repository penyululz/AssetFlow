/**
 * R1 guard. In LabReport 2.6.0 a button component defaulted to type="button",
 * so some forms could not be submitted by click or by Enter.
 *
 * Fails when a <form> has no type="submit" button, or when any <button> leaves
 * its type to the browser default.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export type FormProblem = { file: string; line: number; problem: string };

export function checkSource(file: string, source: string): FormProblem[] {
  const problems: FormProblem[] = [];
  const lineOf = (index: number) => source.slice(0, index).split("\n").length;

  for (const match of source.matchAll(/<form\b[\s\S]*?<\/form>/g)) {
    if (!/<button\b[^>]*\btype="submit"/.test(match[0])) {
      problems.push({ file, line: lineOf(match.index), problem: 'form has no <button type="submit">' });
    }
  }
  for (const match of source.matchAll(/<button\b[^>]*>/g)) {
    if (!/\btype="(submit|button|reset)"/.test(match[0])) {
      problems.push({ file, line: lineOf(match.index), problem: "button has no explicit type" });
    }
  }
  return problems;
}

export function checkProject(root: string): FormProblem[] {
  const problems: FormProblem[] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".tsx")) problems.push(...checkSource(path.relative(root, full), readFileSync(full, "utf8")));
    }
  };
  for (const folder of ["app", "components"]) walk(path.join(root, folder));
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const problems = checkProject(path.resolve(import.meta.dirname, ".."));
  for (const problem of problems) console.error(`${problem.file}:${problem.line} ${problem.problem}`);
  if (problems.length) process.exit(1);
  console.log("Every form has a submit button and every button has an explicit type.");
}
