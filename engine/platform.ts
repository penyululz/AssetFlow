import { execFileSync } from "node:child_process";
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export type Deployment = "windows" | "linux" | "container";
export function programFile(folder: string, name: string, platform: NodeJS.Platform = process.platform) {
  return platform === "win32" ? path.win32.join(folder, name + ".exe") : path.posix.join(folder, name);
}
export type SecretStore = {
  seal(file: string, value: unknown): void;
  open<T>(file: string, what: string): T;
  /** Several at once, in the same order. On Windows this starts PowerShell once in place of once for each. */
  openAll(wanted: { file: string; what: string }[]): unknown[];
};

export function readPrivateFile(file: string): Buffer {
  if (lstatSync(file).isSymbolicLink()) throw new Error("Credential links are not allowed.");
  const flags = process.platform === "win32" ? constants.O_RDONLY :
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const fd = openSync(file, flags);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > 65536 || info.nlink !== 1) throw new Error("Invalid credential file.");
    if (process.platform !== "win32" && (info.uid !== process.geteuid?.() || (info.mode & 0o077) !== 0))
      throw new Error("Credentials have the wrong owner or are readable by others.");
    return readFileSync(fd);
  } finally { closeSync(fd); }
}

// Preserve the existing DPAPI scope, entropy and bytes. Keep stdin and stderr out of diagnostics.
const powershell = (script: string, input: string) => {
  const bin = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0");
  try {
    const result = execFileSync(programFile(bin, "powershell"), ["-NoProfile", "-NonInteractive", "-Command",
      "$ErrorActionPreference='Stop'; " + script], {
      input, encoding:"utf8", windowsHide:true, maxBuffer:1024*1024, stdio:["pipe","pipe","pipe"],
    }).trim();
    if (!result) throw new Error();
    return result.split(/\r?\n/).map(line => Buffer.from(line, "base64"));
  } catch { throw new Error("Windows credential protection failed."); }
};

const PROTECT = `Add-Type -AssemblyName System.Security; $plain=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($plain, [Text.Encoding]::UTF8.GetBytes('AssetManagement.v1'), 'LocalMachine'))`;
const UNPROTECT = `Add-Type -AssemblyName System.Security; foreach ($line in [Console]::In.ReadToEnd().Trim() -split '\\s+') { $sealed=[Convert]::FromBase64String($line); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($sealed, [Text.Encoding]::UTF8.GetBytes('AssetManagement.v1'), 'LocalMachine')) }`;

export function secretStore(platform: NodeJS.Platform = process.platform): SecretStore {
  if (platform !== "win32" && platform !== "linux") throw new Error("Unsupported credential store.");
  return {
    seal(file, value) {
      mkdirSync(path.dirname(file), { recursive:true, mode:0o700 });
      const plain = Buffer.from(JSON.stringify(value), "utf8");
      const bytes = platform === "win32" ? powershell(PROTECT, plain.toString("base64"))[0]! : plain;
      writeFileSync(file, bytes, { flag:"wx", mode:0o600 });
    },
    open<T>(file: string, what: string): T {
      return this.openAll([{ file, what }])[0] as T;
    },
    openAll(wanted) {
      for (const { file, what } of wanted) if (!existsSync(file)) throw new Error(`This host has not been set up: ${what} are missing.`);
      const sealed = wanted.map(({ file }) => readPrivateFile(file));
      const names = wanted.map(({ what }) => what).join(" or ");
      try {
        const plain = platform === "win32" ? powershell(UNPROTECT, sealed.map((bytes) => bytes.toString("base64")).join("\n")) : sealed;
        if (plain.length !== wanted.length) throw new Error();
        return plain.map((bytes) => JSON.parse(bytes.toString("utf8")) as unknown);
      } catch { throw new Error(`The ${names} cannot be opened.`); }
    },
  };
}

// A service-created file ends in .sealed. Plain text files are also supported for private mounts.
export function readConnectionFile(file: string): string {
  try {
    if (!path.isAbsolute(file)) throw new Error();
    const url = file.endsWith(".sealed") ? secretStore().open<string>(file, "application credentials")
      : readPrivateFile(file).toString("utf8").trim();
    if (typeof url !== "string" || /[\r\n\0]/.test(url) || !["postgres:", "postgresql:"].includes(new URL(url).protocol))
      throw new Error();
    return url;
  } catch { throw new Error("Invalid database address file."); }
}

/** Two keys the application needs in a shared workspace: one checks the gateway's word, one opens authenticator seeds. */
export type HostKeys = { route: string; seeds: string };
const keyFiles = new Map<string, HostKeys>();
export function readHostKeys(file: string): HostKeys {
  const known = keyFiles.get(file);
  if (known) return known;
  try {
    if (!path.isAbsolute(file)) throw new Error();
    const value = file.endsWith(".sealed") ? secretStore().open<HostKeys>(file, "host keys") : JSON.parse(readPrivateFile(file).toString("utf8")) as HostKeys;
    if (![value.route, value.seeds].every((key) => typeof key === "string" && Buffer.from(key, "base64url").length === 32) || value.route === value.seeds) throw new Error();
    keyFiles.set(file, value);
    return value;
  } catch { throw new Error("The host key file cannot be used."); }
}
