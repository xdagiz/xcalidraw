import type { NetworkInterfaceInfo } from "node:os";

import { describe, expect, it } from "vite-plus/test";

import { isAllowedRemoteAddress, isPrivateIpv4, lanAddresses } from "./lan";

const entry = (address: string, internal = false) =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the fields read here
  ({
    address,
    netmask: "255.255.255.0",
    family: "IPv4",
    mac: "00:00:00:00:00:00",
    internal,
    cidr: `${address}/24`,
  }) as NetworkInterfaceInfo;

describe("isPrivateIpv4", () => {
  it("accepts RFC1918 addresses", () => {
    expect(isPrivateIpv4("10.0.0.1")).toBe(true);
    expect(isPrivateIpv4("10.255.255.255")).toBe(true);
    expect(isPrivateIpv4("172.16.0.1")).toBe(true);
    expect(isPrivateIpv4("172.31.255.254")).toBe(true);
    expect(isPrivateIpv4("192.168.1.20")).toBe(true);
  });

  it("rejects everything else", () => {
    expect(isPrivateIpv4("172.15.1.1")).toBe(false);
    expect(isPrivateIpv4("172.32.1.1")).toBe(false);
    expect(isPrivateIpv4("169.254.1.1")).toBe(false);
    expect(isPrivateIpv4("127.0.0.1")).toBe(false);
    expect(isPrivateIpv4("100.64.0.1")).toBe(false);
    expect(isPrivateIpv4("8.8.8.8")).toBe(false);
    expect(isPrivateIpv4("::1")).toBe(false);
    expect(isPrivateIpv4("not-an-address")).toBe(false);
    expect(isPrivateIpv4("192.168.1")).toBe(false);
  });
});

describe("lanAddresses", () => {
  it("keeps only external private IPv4 addresses, deduplicated and sorted", () => {
    const interfaces = {
      lo: [entry("127.0.0.1", true)],
      wifi: [entry("192.168.1.20"), entry("fe80::1")],
      eth: [entry("10.0.0.5")],
      virtual: [entry("172.20.0.1"), entry("192.168.1.20")],
      public: [entry("203.0.113.8")],
      internal: [entry("10.0.0.9", true)],
    };

    expect(lanAddresses(interfaces)).toEqual(["10.0.0.5", "172.20.0.1", "192.168.1.20"]);
    expect(isAllowedRemoteAddress("10.0.0.5", interfaces)).toBe(true);
    expect(isAllowedRemoteAddress("203.0.113.8", interfaces)).toBe(false);
    expect(isAllowedRemoteAddress("0.0.0.0", interfaces)).toBe(false);
  });
});
