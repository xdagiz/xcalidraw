import { isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import type { NetworkInterfaceInfo } from "node:os";

type Interfaces = NodeJS.Dict<NetworkInterfaceInfo[]>;

export const isPrivateIpv4 = (address: string) => {
  if (!isIPv4(address)) return false;
  const [first, second] = address.split(".").map(Number);
  if (first === 10) return true;
  if (first === 172 && second >= 16 && second <= 31) return true;
  return first === 192 && second === 168;
};

export const lanAddresses = (interfaces: Interfaces = networkInterfaces()) => {
  const addresses = new Set<string>();
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.internal || entry.family !== "IPv4") continue;
      if (isPrivateIpv4(entry.address)) addresses.add(entry.address);
    }
  }
  return [...addresses].toSorted();
};

export const isAllowedRemoteAddress = (address: string, interfaces?: Interfaces) =>
  lanAddresses(interfaces).includes(address);
