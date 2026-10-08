import { isIP } from "node:net";

/** True for a well-formed IPv4 or IPv6 address. */
export function isIpAddress(value: string): boolean {
  return isIP(value) !== 0;
}
