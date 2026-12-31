import { isIPv4, isIPv6 } from "node:net";

/** Whether whoever runs the site says that its proxy writes the visitor's own address into the request. */
export const trustsProxy = (): boolean => ["1", "true"].includes(process.env.TRUST_PROXY ?? "");

/** What to count the sender of a request by, as far as its headers say (see `callerIp`, caller.ts). */
export const addressOf = (headers: Pick<Headers, "get">): string => addressBlock(headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local");

/**
 * What to count a visitor by. One IPv6 line comes with 2^64 addresses, so a limit on a single one is
 * no limit: the first half of the address stands for the line. An IPv4 address is counted as it is,
 * also when the system writes it as an IPv6 one.
 */
export function addressBlock(ip: string): string {
  if (!isIPv6(ip)) return ip;
  const mapped = ip.toLowerCase().startsWith("::ffff:") ? ip.slice(7) : "";
  if (isIPv4(mapped)) return mapped;
  const [address = ""] = ip.split("%");
  const [head = "", tail] = new URL(`http://[${address}]`).hostname.slice(1, -1).split("::");
  const parts = (text: string) => (text ? text.split(":") : []);
  const zeros = 8 - parts(head).length - parts(tail ?? "").length;
  const all = tail === undefined ? parts(head) : [...parts(head), ...Array<string>(zeros).fill("0"), ...parts(tail)];
  return `${all.slice(0, 4).join(":")}::/64`;
}
