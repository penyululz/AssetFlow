/**
 * The part of PostgreSQL an installation uses. The download also holds a graphical installer, translations, other
 * programming languages and some thirty tools that AssetFlow never runs. Leaving them out makes the installation
 * smaller and leaves fewer programs on the computer.
 *
 * What is kept is listed, never what is dropped, so a newer PostgreSQL cannot bring something in unnoticed.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/** Every program the engine, the packages or their checks start (engine/database.ts, engine/backup.ts). */
export const PROGRAMS = ["postgres", "initdb", "pg_ctl", "pg_dump", "pg_restore", "pg_isready", "psql"];
/** plpgsql: triggers and functions. pg_trgm: search. dict_snowball: a new database refers to it. pgoutput and libpqwalreceiver: the server's own. */
const MODULES = /^(plpgsql|pg_trgm|dict_snowball|libpqwalreceiver|pgoutput|[a-z0-9_]+_and_[a-z0-9_]+)\.(dll|so)$/i;
const EXTENSIONS = /^(plpgsql|pg_trgm)(\.control|--.*\.sql)$/;

/** The libraries a Windows program asks for by name that are in the same folder, and theirs in turn. */
export function neededLibraries(bin: string, files: string[]): Set<string> {
  const here = new Map(readdirSync(bin).filter((name) => /\.dll$/i.test(name)).map((name) => [name.toLowerCase(), name]));
  const found = new Set<string>();
  const waiting = [...files];
  while (waiting.length) {
    const text = readFileSync(waiting.pop()!).toString("latin1").toLowerCase();
    for (const [key, name] of here) {
      if (found.has(name) || !text.includes(key)) continue;
      found.add(name);
      waiting.push(path.join(bin, name));
    }
  }
  return found;
}

export function copyDatabase(from: string, to: string) {
  const copy = (source: string, target: string, filter?: (file: string) => boolean) => cpSync(source, target, { recursive: true, dereference: true, filter });
  const bin = path.join(from, "bin");
  const windows = existsSync(path.join(bin, "postgres.exe"));
  const programs = PROGRAMS.map((name) => (windows ? `${name}.exe` : name));
  mkdirSync(path.join(to, "bin"), { recursive: true });
  for (const name of programs) copy(path.join(bin, name), path.join(to, "bin", name));

  // Windows keeps modules in lib; Linux builds may keep them one folder down, beside the shared libraries.
  const libraries = path.join(from, "lib");
  const modules: string[] = [];
  copy(libraries, path.join(to, "lib"), (file) => {
    const relative = path.relative(libraries, file).split(path.sep);
    const name = relative.at(-1)!;
    if (!name) return true;
    if (statSync(file).isDirectory()) return !["pgxs", "pkgconfig", "bitcode", "cmake"].includes(name);
    // A shared library on Linux has "lib" in front and is needed by the programs; keep those.
    const keep = MODULES.test(name) || (!windows && /^lib.*\.so(\.|$)/.test(name));
    if (keep) modules.push(file);
    return keep;
  });
  if (windows) for (const name of neededLibraries(bin, [...programs.map((name) => path.join(bin, name)), ...modules])) copy(path.join(bin, name), path.join(to, "bin", name));

  const share = path.join(from, "share");
  copy(share, path.join(to, "share"), (file) => {
    const relative = path.relative(share, file).split(path.sep);
    if (relative.some((part) => ["locale", "doc", "man", "contrib"].includes(part))) return false;
    return relative.at(-2) !== "extension" || EXTENSIONS.test(relative.at(-1)!);
  });
}
