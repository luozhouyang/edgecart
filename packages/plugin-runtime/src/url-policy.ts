/**
 * Destination policy for plugin `httpFetch`.
 *
 * The plugin host has no egress allow-list of its own beyond the manifest's
 * `allowedHosts`, and a hostname can reach loopback/link-local/metadata
 * addresses through IPv4-mapped IPv6, IPv6 unique-local ranges, trailing-dot
 * forms and single-label names. This module classifies all of those without
 * relying on DNS, so the check stays deterministic inside Workers.
 */

const PRIVATE_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".home.arpa",
  ".lan",
];

function parseIPv4(hostname: string): number[] | null {
  const parts = hostname.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (!Number.isInteger(value) || value < 0 || value > 255) return null;
    octets.push(value);
  }
  return octets;
}

function isReservedIPv4(octets: number[]): boolean {
  const [a, b, c] = octets;
  // 0.0.0.0/8 "this network", 10/8 private, 127/8 loopback.
  if (a === 0 || a === 10 || a === 127) return true;
  // 100.64.0.0/10 carrier-grade NAT.
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 169.254.0.0/16 link-local (cloud metadata lives here).
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 private.
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24 IETF protocol assignments.
  if (a === 192 && b === 0 && c === 0) return true;
  // 192.0.2.0/24 TEST-NET-1.
  if (a === 192 && b === 0 && c === 2) return true;
  // 192.88.99.0/24 6to4 relay anycast.
  if (a === 192 && b === 88 && c === 99) return true;
  // 192.168.0.0/16 private.
  if (a === 192 && b === 168) return true;
  // 198.18.0.0/15 benchmarking.
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 198.51.100.0/24 TEST-NET-2.
  if (a === 198 && b === 51 && c === 100) return true;
  // 203.0.113.0/24 TEST-NET-3.
  if (a === 203 && b === 0 && c === 113) return true;
  // 224/4 multicast, 240/4 reserved, 255.255.255.255 broadcast.
  if (a >= 224) return true;
  return false;
}

/** Expands an IPv6 literal (brackets already removed) to eight uint16 groups. */
function parseIPv6(hostname: string): number[] | null {
  if (hostname.includes(".")) {
    // Embedded IPv4 tail, e.g. ::ffff:169.254.169.254.
    const lastColon = hostname.lastIndexOf(":");
    if (lastColon === -1) return null;
    const embedded = parseIPv4(hostname.slice(lastColon + 1));
    if (!embedded) return null;
    hostname =
      hostname.slice(0, lastColon + 1) +
      `${((embedded[0] << 8) | embedded[1]).toString(16)}:${(
        (embedded[2] << 8) |
        embedded[3]
      ).toString(16)}`;
  }

  const halves = hostname.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 1) return null;

  const groups: number[] = [];
  for (const part of [...left, ...Array(missing).fill("0"), ...right]) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return null;
    groups.push(parseInt(part, 16));
  }
  return groups.length === 8 ? groups : null;
}

function isReservedIPv6(groups: number[]): boolean {
  const first = groups[0];
  // Only global unicast (2000::/3) is a public destination.
  if ((first & 0xe000) !== 0x2000) return true;
  // 2001:db8::/32 documentation.
  if (first === 0x2001 && groups[1] === 0x0db8) return true;
  // 2001::/32 Teredo, 2001:2::/48 benchmarking, 2001:10::/28 and
  // 2001:20::/28 ORCHID.
  if (
    first === 0x2001 &&
    (groups[1] === 0x0000 ||
      groups[1] === 0x0002 ||
      (groups[1] & 0xffe0) === 0x0000 ||
      (groups[1] & 0xffe0) === 0x0020)
  ) {
    return true;
  }
  // 2002::/16 6to4 embeds an arbitrary IPv4 destination.
  if (first === 0x2002) return true;
  return false;
}

/**
 * Returns true when a URL hostname must not be reachable from a plugin.
 * Callers pass `URL.hostname`, which keeps brackets around IPv6 literals.
 */
export function isDeniedHostname(rawHostname: string): boolean {
  let hostname = rawHostname.trim().toLowerCase();
  while (hostname.endsWith(".")) hostname = hostname.slice(0, -1);
  if (hostname.length === 0) return true;

  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    const groups = parseIPv6(hostname.slice(1, -1));
    return groups === null ? true : isReservedIPv6(groups);
  }

  if (hostname === "localhost") return true;
  if (PRIVATE_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
    return true;
  }
  // A single-label name is resolved by the local search domain; it is never a
  // public destination and is a common DNS-rebinding target.
  if (!hostname.includes(".")) return true;

  const ipv4 = parseIPv4(hostname);
  if (ipv4) return isReservedIPv4(ipv4);
  return false;
}
