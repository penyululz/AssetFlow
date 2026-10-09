/**
 * Checking that a host is the host it claims to be, and trusting it on this computer.
 *
 * Every host has its own private certificate authority. Its PUBLIC certificate (a .crt file, no secret in it)
 * is handed over by the person who runs the host. With that file:
 *  - `checkHost` connects to an address and accepts it only if it proves, with a certificate issued by that
 *    authority and valid for that address, that it is the host. An address found by discovery, or typed in,
 *    proves nothing by itself.
 *  - `installTrust` adds the authority to THIS Windows user's trusted list, so the browser accepts the host.
 *    Windows shows its own confirmation, which only the person at the computer can answer. Nothing is ever
 *    installed without being asked for, and nothing is installed for other users or other computers.
 */
import { execFile } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import tls from "node:tls";

/** Reads a certificate file and says what it is. Throws with a plain reason if it is not a usable authority certificate. */
export function readAuthority(file) {
  let certificate;
  try {
    certificate = new X509Certificate(readFileSync(file));
  } catch {
    throw new Error("That file is not a certificate. Ask for the file the host's launcher saves with \"Save the certificate for other devices\".");
  }
  if (!certificate.ca) throw new Error("That certificate is not a certificate authority's, so it cannot be used to recognise a host.");
  if (new Date(certificate.validTo).getTime() < Date.now()) throw new Error("That certificate has expired. Ask for the current one from the host.");
  return { pem: certificate.toString(), subject: certificate.subject.replace(/\n/g, ", "), fingerprint: certificate.fingerprint256, validTo: certificate.validTo, raw: certificate };
}

/** True when `pem` (a certificate from a connection) was issued, directly or through an intermediate, by `authority`. */
export function issuedBy(chainPems, authority) {
  try {
    const chain = chainPems.map((pem) => new X509Certificate(pem));
    // Each certificate must name the next as its issuer AND carry that issuer's signature.
    const signedBy = (certificate, issuer) => certificate.checkIssued(issuer) && certificate.verify(issuer.publicKey);
    for (let index = 0; index < chain.length; index++) {
      const issuer = chain[index + 1];
      if (issuer) {
        if (!signedBy(chain[index], issuer)) return false;
      } else {
        // The top of what was presented must be the authority itself, or issued and signed by it.
        return chain[index].fingerprint256 === authority.raw.fingerprint256 || signedBy(chain[index], authority.raw);
      }
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Connects to https://host:port and checks it against the authority.
 * Resolves { ok: true } or { ok: false, reason } in words a person can act on. Never throws.
 */
export function checkHost(url, authority, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let target;
    try {
      target = new URL(url);
    } catch {
      return resolve({ ok: false, reason: "That is not an address. It should look like https://assets.local:8443" });
    }
    if (target.protocol !== "https:") return resolve({ ok: false, reason: "The address must start with https://" });
    const host = target.hostname.replace(/^\[|\]$/g, "");
    const socket = tls.connect({ host, port: Number(target.port || 443), servername: /^[\d.]+$/.test(host) ? undefined : host, ca: [authority.pem], rejectUnauthorized: true, timeout: timeoutMs }, () => {
      socket.end();
      resolve({ ok: true });
    });
    socket.on("timeout", () => {
      socket.destroy();
      resolve({ ok: false, reason: "Nothing answered at that address. Check that the host is on, and that this device is on the same network." });
    });
    socket.on("error", (error) => {
      const code = error.code ?? "";
      const reason =
        code === "ENOTFOUND" ? "That name could not be found on this network. Try the host's address in numbers instead."
        : code === "ECONNREFUSED" ? "The computer at that address is not running Asset Management, or its firewall refuses the connection."
        : code === "ERR_TLS_CERT_ALTNAME_INVALID" ? "A host answered, and its certificate is from the right authority, but not for this address. Use one of the addresses shown on the host's own screen."
        : /CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code) ? "Something answered at that address, but it could NOT prove it is the host this certificate belongs to. Do not use it. Check the address and the certificate file with the person who runs the host."
        : `The connection failed (${code || error.message}).`;
      resolve({ ok: false, reason });
    });
  });
}

/** Adds the authority to this Windows user's trusted authorities. Windows asks the person to confirm. */
export function installTrust(file) {
  return new Promise((resolve) => {
    execFile("certutil.exe", ["-user", "-addstore", "Root", file], { windowsHide: true }, (error, stdout) => {
      resolve(error ? { ok: false, reason: /denied|cancel/i.test(String(stdout)) ? "The certificate was not added: it was not confirmed." : "Windows did not add the certificate. Nothing was changed." } : { ok: true });
    });
  });
}

/** Whether this Windows user already trusts the authority. */
export function trustInstalled(authority) {
  return new Promise((resolve) => {
    execFile("certutil.exe", ["-user", "-store", "Root", authority.raw.serialNumber], { windowsHide: true }, (error, stdout) => resolve(!error && String(stdout).toLowerCase().replace(/\s/g, "").includes(authority.raw.fingerprint.replace(/:/g, "").toLowerCase())));
  });
}

const SERVER_AUTH = "1.3.6.1.5.5.7.3.1";

/**
 * Decides whether a chain presented for `hostname` is acceptable under ONE authority, and nothing else.
 * This is the whole decision for the launcher's host window: Windows' own list of trusted authorities plays
 * no part in it, so a certificate from any other authority, however widely trusted, is refused.
 *
 * Checked: the chain is short (a server certificate, at most one intermediate, optionally the authority
 * itself); every certificate is within its dates; each names the next as its issuer and carries its
 * signature; everything above the server certificate is marked as an authority; the top is the chosen
 * authority or issued by it; the server certificate is for this name and, if it says what it is for, for
 * identifying a server.
 * Not checked (this is a private authority with one job): name constraints and revocation.
 * Returns { ok: true } or { ok: false, reason }.
 */
export function validateChain(chainPems, authority, hostname, now = Date.now()) {
  let chain;
  try {
    chain = chainPems.map((pem) => new X509Certificate(pem));
  } catch {
    return { ok: false, reason: "The certificate could not be read." };
  }
  if (chain.length < 1 || chain.length > 3) return { ok: false, reason: "The certificate chain is not the shape this host uses." };
  for (const certificate of [...chain, authority.raw]) {
    if (new Date(certificate.validFrom).getTime() > now || new Date(certificate.validTo).getTime() < now) return { ok: false, reason: "A certificate in the chain is not valid at this time. Check this computer's clock." };
  }
  const leaf = chain[0];
  if (leaf.ca) return { ok: false, reason: "The host presented an authority's certificate as its own." };
  for (const above of chain.slice(1)) if (!above.ca) return { ok: false, reason: "The chain goes through a certificate that is not an authority." };
  if (!authority.raw.ca) return { ok: false, reason: "The chosen certificate is not an authority's." };
  if (!issuedBy(chainPems, authority)) return { ok: false, reason: "The certificate was not issued by this host's authority." };
  const named = /^[\d.]+$/.test(hostname) || hostname.includes(":") ? leaf.checkIP(hostname.replace(/^\[|\]$/g, "")) !== undefined : leaf.checkHost(hostname) !== undefined;
  if (!named) return { ok: false, reason: "The certificate is not for this address." };
  const purposes = leaf.keyUsage;
  if (Array.isArray(purposes) && purposes.length > 0 && !purposes.includes(SERVER_AUTH)) return { ok: false, reason: "The certificate is not one for identifying a server." };
  return { ok: true };
}