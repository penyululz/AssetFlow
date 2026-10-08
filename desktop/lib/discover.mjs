/**
 * Finds Asset Management hosts on the local network.
 *
 * It asks the network, with mDNS / DNS-SD, who offers the "_assetmgmt._tcp" service, and reads the answers.
 * This is a question to the local network only; nothing leaves it. On a network that blocks multicast or
 * keeps devices apart, nothing answers, and the address has to be typed in instead.
 *
 * An answer says where a host claims to be. It proves nothing about who it is: that is what the certificate
 * check is for (see trust.mjs).
 */
import dgram from "node:dgram";
import os from "node:os";

export const SERVICE = "_assetmgmt._tcp.local";
const GROUP = "224.0.0.251";
const PORT = 5353;

/** A DNS name as the bytes of a question. */
function encodeName(name) {
  return Buffer.concat([...name.split(".").filter(Boolean).map((label) => Buffer.concat([Buffer.from([Buffer.byteLength(label)]), Buffer.from(label)])), Buffer.from([0])]);
}
export const question = (name = SERVICE) => Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), encodeName(name), Buffer.from([0, 12, 0, 1])]);

/** Reads a (possibly compressed) DNS name. Returns the name and the offset just after it in the original place. */
function readName(message, offset, depth = 0) {
  const labels = [];
  let at = offset;
  let end = -1;
  for (let guard = 0; guard < 128; guard++) {
    if (at >= message.length) throw new Error("truncated name");
    const length = message[at];
    if (length === 0) {
      at += 1;
      break;
    }
    if ((length & 0xc0) === 0xc0) {
      if (at + 1 >= message.length || depth > 16) throw new Error("bad pointer");
      if (end < 0) end = at + 2;
      const target = ((length & 0x3f) << 8) | message[at + 1];
      const rest = readName(message, target, depth + 1);
      labels.push(...rest.labels);
      at = -1;
      break;
    }
    if (length > 63 || at + 1 + length > message.length) throw new Error("bad label");
    labels.push(message.toString("utf8", at + 1, at + 1 + length));
    at += 1 + length;
  }
  return { labels, next: end >= 0 ? end : at };
}

/**
 * Reads one mDNS message into its records. Anything malformed is ignored: this is data from the network.
 * Returns [{ name, type, ... }] for PTR, SRV, TXT and A records.
 */
export function parseMessage(message) {
  const records = [];
  try {
    if (message.length < 12) return records;
    const questions = message.readUInt16BE(4);
    const total = message.readUInt16BE(6) + message.readUInt16BE(8) + message.readUInt16BE(10);
    let at = 12;
    for (let index = 0; index < questions; index++) at = readName(message, at).next + 4;
    for (let index = 0; index < total && index < 200; index++) {
      const owner = readName(message, at);
      at = owner.next;
      if (at + 10 > message.length) break;
      const type = message.readUInt16BE(at);
      const length = message.readUInt16BE(at + 8);
      const data = at + 10;
      if (data + length > message.length) break;
      const name = owner.labels.join(".");
      if (type === 12) records.push({ type: "PTR", name, target: readName(message, data).labels.join("."), instance: readName(message, data).labels[0] ?? "" });
      else if (type === 33 && length >= 7) records.push({ type: "SRV", name, port: message.readUInt16BE(data + 4), target: readName(message, data + 6).labels.join(".") });
      else if (type === 1 && length === 4) records.push({ type: "A", name, address: [...message.subarray(data, data + 4)].join(".") });
      else if (type === 16) {
        const text = {};
        for (let cursor = data; cursor < data + length; ) {
          const size = message[cursor];
          const entry = message.toString("utf8", cursor + 1, Math.min(cursor + 1 + size, data + length));
          const equals = entry.indexOf("=");
          if (equals > 0) text[entry.slice(0, equals)] = entry.slice(equals + 1);
          cursor += 1 + size;
        }
        records.push({ type: "TXT", name, text });
      }
      at = data + length;
    }
  } catch {
    // not a message we can read: whatever was read before the fault is still returned
  }
  return records;
}

/** Puts the records heard so far together into hosts. Only complete ones (a name, a port, an address) are returned. */
export function hostsFrom(records) {
  const lower = (text) => text.toLowerCase();
  const hosts = [];
  for (const pointer of records.filter((record) => record.type === "PTR" && lower(record.name) === SERVICE)) {
    const service = records.find((record) => record.type === "SRV" && lower(record.name) === lower(pointer.target));
    if (!service) continue;
    const text = records.find((record) => record.type === "TXT" && lower(record.name) === lower(pointer.target))?.text ?? {};
    const addresses = [...new Set(records.filter((record) => record.type === "A" && lower(record.name) === lower(service.target)).map((record) => record.address))];
    if (addresses.length === 0) continue;
    const host = service.target.replace(/\.$/, "");
    if (hosts.some((entry) => entry.host === host)) continue;
    // Shown to a person, so kept short and plain; used in an address, so limited to what a host name may hold.
    if (!/^[A-Za-z0-9()-]{1,63}\.local$/.test(host) || !(service.port >= 1024 && service.port <= 65535)) continue;
    hosts.push({ label: String(pointer.instance).slice(0, 80), host, port: service.port, addresses, hostId: typeof text.host === "string" && /^[0-9a-f]{6}$/.test(text.host) ? text.host : null, url: `https://${host}:${service.port}` });
  }
  return hosts;
}

/** Listens for `ms` milliseconds and returns the hosts that answered. Never throws: no answer is an empty list. */
export function discover(ms = 3000) {
  return new Promise((resolve) => {
    const heard = [];
    const sockets = [];
    const finish = () => {
      for (const socket of sockets) {
        try {
          socket.close();
        } catch {
          // already closed
        }
      }
      resolve(hostsFrom(heard));
    };
    const interfaces = Object.values(os.networkInterfaces()).flat().filter((entry) => entry && entry.family === "IPv4" && !entry.internal).map((entry) => entry.address);
    // One socket per network adapter (plus this computer itself), so a host on any of them is asked.
    for (const address of [...new Set([...interfaces, "127.0.0.1"])]) {
      const socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
      sockets.push(socket);
      socket.on("error", () => undefined);
      socket.on("message", (message) => heard.push(...parseMessage(message)));
      socket.bind(PORT, () => {
        try {
          socket.addMembership(GROUP, address);
          socket.setMulticastInterface(address);
          socket.setMulticastTTL(255);
          socket.send(question(), PORT, GROUP);
          setTimeout(() => socket.send(question(), PORT, GROUP, () => undefined), 700).unref?.();
        } catch {
          // this adapter does not do multicast
        }
      });
    }
    setTimeout(finish, ms);
  });
}
