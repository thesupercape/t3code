import type { ConnectClientDirectory } from "@t3tools/contracts";

// Keys are Connect codes (without the firm prefix). Include older T3 codes here too.
const clientAliases: Readonly<Record<string, readonly string[]>> = {
  HT: ["HTA", "Hartlaub"],
  ITA: ["IT Ally", "ITAlly"],
  GCM: ["Gottcha Covered", "Gotcha Covered"],
  BLC: ["Buckeye Lawn Care", "Buckeye"],
  CSS: ["Cincy Security", "Cincinnati Security and Sound"],
  NH: ["New Hope"],
  RPK: ["RPKC", "River Pools"],
  FCI: ["Focus Cincinnati"],
  FKC: ["Focus Kansas"],
  FALR: ["Faler Roofing"],
  ALP153: ["ALP", "American Legion"],
  BSL: ["Blue Siteworks"],
  JFL: ["Ferris Law", "Jim Ferris", "RSQ Jim Ferris Law"],
  BDS: ["BYD", "Backyard Dream"],
  TLWM: ["LWM", "Living Water Ministries"],
  "CMR OL": ["CMR Outdoor"],
  MERC: ["Minkari", "Earth Rabbit"],
  TFS: ["Trilogy Fitness"],
  KMA: ["Ken Manges"],
  CSTD: ["CST Dev", "UPS Store"],
  STEM: ["STEM Electrical"],
};

export function withClientAliases(clients: ConnectClientDirectory): ConnectClientDirectory {
  const aliases = new Map(Object.entries(clientAliases));
  const directory = clients.map(({ code, name }) => {
    const key = code.replace(/^(?:HTA?|HTC|HST|BEC?|RSQ)\s+/i, "").toUpperCase();
    const names = aliases.get(key) ?? [];
    aliases.delete(key);
    return { code, name, aliases: names };
  });
  for (const [code, names] of aliases) {
    directory.push({
      code,
      name: names.find((name) => name.includes(" ")) ?? names.at(-1) ?? code,
      aliases: names,
    });
  }
  return directory;
}
