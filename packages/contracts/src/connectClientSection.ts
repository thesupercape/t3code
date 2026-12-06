import { resolveProjectSectionContext, type ProjectSection } from "./project.ts";

export interface ConnectClient {
  /** Shares the list choice across sections for the same existing client identity. */
  readonly key: string;
  readonly label: string;
  readonly code?: string;
  readonly name?: string;
  readonly clientName?: string;
}

const SECTION_NAME = /^(HTA|HT|HST|RSQ|BE)\s+(\S+)(?:\s+(.*))?$/;
const CLIENT_CODE = /^[A-Z][A-Z0-9&]{1,7}$/;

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
  const match = SECTION_NAME.exec(section.name.trim());
  const hasCode = match !== null && CLIENT_CODE.test(match[2]!);
  const code = hasCode ? `${match[1]} ${match[2]}` : undefined;
  const name = match
    ? hasCode
      ? match[3]
      : [match[2], match[3]].filter(Boolean).join(" ")
    : undefined;
  if (!code && !clientName) return null;
  return {
    key: clientName ? `client:${clientName}` : `code:${code}`,
    label: section.name.trim(),
    ...(code ? { code } : {}),
    ...(name ? { name } : {}),
    ...(clientName ? { clientName } : {}),
  };
}
