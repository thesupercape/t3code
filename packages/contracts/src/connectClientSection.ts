import { resolveProjectSectionContext, type ProjectSection } from "./project.ts";

export interface ConnectClient {
  /** Shares the list choice across sections for the same existing client identity. */
  readonly key: string;
  readonly label: string;
  readonly code?: string;
  readonly name?: string;
  readonly clientName?: string;
  /** True when the section names multiple distinct client codes without one saved company name. */
  readonly multipleClients?: boolean;
}

const SECTION_NAME = /^(HTA|HT|HST|RSQ|BE)\s+(\S+)(?:\s+(.*))?$/;
const CLIENT_CODE = /^[A-Z][A-Z0-9&]{1,7}$/;
const SECOND_CLIENT_CODE = /^[A-Z][A-Z0-9&]{2,7}$/;

function hasMultipleClientCodes(firstCode: string, rest: string | undefined): boolean {
  const secondToken = rest?.trim().split(/\s+/)[0];
  if (!secondToken || !SECOND_CLIENT_CODE.test(secondToken)) return false;
  // Single-client names can start with an acronym from their own code (e.g. "HT ITA IT Ally",
  // "HT CSTD CST Dev", "HT CBTS CB Tech"); distinct codes like "HT CMR BYD ..." or
  // "RSQ NTRE VAL LWM" belong to multi-client sections.
  return !firstCode.startsWith(secondToken) && !secondToken.startsWith(firstCode);
}

/** A section is a client section when it carries a firm code or a saved company name. */
export function connectClientForSection(
  sections: readonly ProjectSection[],
  sectionId: string | null | undefined,
): ConnectClient | null {
  const section = sections.find((entry) => entry.id === sectionId);
  if (!section) return null;
  const clientName = resolveProjectSectionContext(sections, section.id).scope.clientName?.trim();
  // Nested work sections share their parent client's identity and list choice.
  if (!SECTION_NAME.test(section.name.trim()) && !clientName && section.parentSectionId) {
    const seen = new Set([section.id]);
    let parent = sections.find((entry) => entry.id === section.parentSectionId);
    while (parent && !seen.has(parent.id)) {
      seen.add(parent.id);
      if (SECTION_NAME.test(parent.name.trim()))
        return connectClientForSection(sections, parent.id);
      parent = sections.find((entry) => entry.id === parent?.parentSectionId);
    }
  }
  const trimmedName = section.name.trim();
  const match = SECTION_NAME.exec(trimmedName);
  const hasCode = match !== null && CLIENT_CODE.test(match[2]!);
  const multipleClients = hasCode && !clientName && hasMultipleClientCodes(match[2]!, match[3]);
  const code = hasCode && !multipleClients ? `${match[1]} ${match[2]}` : undefined;
  const name = match
    ? hasCode && !multipleClients
      ? match[3]
      : [match[2], match[3]].filter(Boolean).join(" ")
    : undefined;
  if (!code && !clientName && !multipleClients) return null;
  return {
    key: clientName ? `client:${clientName}` : code ? `code:${code}` : `section:${trimmedName}`,
    label: trimmedName,
    ...(code ? { code } : {}),
    ...(name ? { name } : {}),
    ...(clientName ? { clientName } : {}),
    ...(multipleClients ? { multipleClients: true } : {}),
  };
}
