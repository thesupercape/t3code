export interface OrlaDecisionOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string | undefined;
  readonly recommended: boolean;
  readonly recommendedReason?: string | undefined;
}

export interface OrlaDecisionFact {
  readonly label?: string | undefined;
  readonly value: string;
}

export interface OrlaDecisionQuestion {
  readonly id: string;
  readonly question: string;
  readonly detail?: string | undefined;
  readonly multiSelect: boolean;
  readonly notePlaceholder?: string | undefined;
  readonly options: ReadonlyArray<OrlaDecisionOption>;
}

export interface OrlaDecisionSection {
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly category?: string | undefined;
  readonly whatIsHappening: string;
  readonly whyItMatters?: string | undefined;
  readonly facts: ReadonlyArray<OrlaDecisionFact>;
  readonly questions: ReadonlyArray<OrlaDecisionQuestion>;
}

export interface OrlaDecisionDeck {
  readonly id: string;
  readonly title: string;
  readonly intro?: string | undefined;
  readonly sections: ReadonlyArray<OrlaDecisionSection>;
}

export interface OrlaQuestionAnswerDraft {
  readonly selectedOptionIds: ReadonlyArray<string>;
  readonly note: string;
}

export type OrlaDecisionAnswerMap = Record<string, OrlaQuestionAnswerDraft>;

export interface OrlaSectionProgress {
  readonly sectionId: string;
  readonly answeredCount: number;
  readonly totalCount: number;
  readonly isComplete: boolean;
  readonly hasAnyAnswer: boolean;
}

export interface OrlaDeckProgress {
  readonly answeredSectionCount: number;
  readonly partialOrAnsweredSectionCount: number;
  readonly totalSectionCount: number;
  readonly answeredQuestionCount: number;
  readonly totalQuestionCount: number;
  readonly allComplete: boolean;
  readonly hasAnyAnswer: boolean;
  readonly bySectionId: Record<string, OrlaSectionProgress>;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Deterministic lightweight hash for keying local drafts to a specific decision block. */
export function hashOrlaDecisionCode(code: string): string {
  let hash = 2166136261;
  for (let i = 0; i < code.length; i += 1) {
    hash ^= code.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function parseOption(raw: unknown, index: number): OrlaDecisionOption | null {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const recommendedPrefix = /^\(recommended\)\s*/iu;
    const recommendedSuffix = /\s*\(recommended\)$/iu;
    const recommended = recommendedPrefix.test(trimmed) || recommendedSuffix.test(trimmed);
    const label = trimmed.replace(recommendedPrefix, "").replace(recommendedSuffix, "").trim();
    if (!label) return null;
    return {
      id: `opt-${index + 1}`,
      label,
      recommended,
    };
  }
  if (!isRecord(raw)) return null;
  const label = asNonEmptyString(raw.label ?? raw.title ?? raw.text);
  if (!label) return null;
  const id = asNonEmptyString(raw.id ?? raw.value) ?? `opt-${index + 1}`;
  const description = asNonEmptyString(raw.description ?? raw.detail);
  const recommended = raw.recommended === true;
  const recommendedReason = asNonEmptyString(raw.recommendedReason ?? raw.reason);
  return {
    id,
    label,
    ...(description ? { description } : {}),
    recommended,
    ...(recommendedReason ? { recommendedReason } : {}),
  };
}

function parseFacts(raw: unknown): ReadonlyArray<OrlaDecisionFact> {
  if (!Array.isArray(raw)) return [];
  const facts: OrlaDecisionFact[] = [];
  for (const entry of raw) {
    if (typeof entry === "string") {
      const value = entry.trim();
      if (value) facts.push({ value });
      continue;
    }
    if (!isRecord(entry)) continue;
    const value = asNonEmptyString(entry.value ?? entry.text);
    if (!value) continue;
    const label = asNonEmptyString(entry.label ?? entry.key);
    facts.push(label ? { label, value } : { value });
  }
  return facts;
}

function parseQuestion(
  raw: unknown,
  sectionId: string,
  index: number,
): OrlaDecisionQuestion | null {
  if (!isRecord(raw)) return null;
  const question = asNonEmptyString(raw.question ?? raw.prompt ?? raw.title);
  if (!question) return null;
  const id = asNonEmptyString(raw.id) ?? `${sectionId}-q${index + 1}`;
  const detail = asNonEmptyString(raw.detail ?? raw.description ?? raw.help);
  const multiSelect =
    raw.multiSelect === true || raw.multi_select === true || raw.multiple === true;
  const notePlaceholder = asNonEmptyString(raw.notePlaceholder ?? raw.note_placeholder);
  const rawOptions = Array.isArray(raw.options)
    ? raw.options
    : Array.isArray(raw.choices)
      ? raw.choices
      : [];
  const seenOptionIds = new Set<string>();
  const options: OrlaDecisionOption[] = [];
  for (let i = 0; i < rawOptions.length; i += 1) {
    const parsed = parseOption(rawOptions[i], i);
    if (!parsed) continue;
    let uniqueId = parsed.id;
    while (seenOptionIds.has(uniqueId)) {
      uniqueId = `${parsed.id}-${i + 1}`;
    }
    seenOptionIds.add(uniqueId);
    options.push(uniqueId === parsed.id ? parsed : { ...parsed, id: uniqueId });
  }
  return {
    id,
    question,
    ...(detail ? { detail } : {}),
    multiSelect,
    ...(notePlaceholder ? { notePlaceholder } : {}),
    options,
  };
}

function parseSection(raw: unknown, index: number): OrlaDecisionSection | null {
  if (!isRecord(raw)) return null;
  const title = asNonEmptyString(raw.title ?? raw.name ?? raw.topic ?? raw.section);
  if (!title) return null;
  const id = asNonEmptyString(raw.id) ?? `section-${index + 1}`;
  const subtitle = asNonEmptyString(raw.subtitle ?? raw.teaser);
  const category = asNonEmptyString(raw.category ?? raw.tag ?? raw.group);
  const whatIsHappening =
    asNonEmptyString(
      raw.whatIsHappening ?? raw.what_is_happening ?? raw.context ?? raw.summary ?? raw.background,
    ) ?? "";
  const whyItMatters = asNonEmptyString(raw.whyItMatters ?? raw.why_it_matters ?? raw.why);
  const facts = parseFacts(raw.facts ?? raw.details);

  const rawQuestions = Array.isArray(raw.questions)
    ? raw.questions
    : Array.isArray(raw.decisions)
      ? raw.decisions
      : raw.question
        ? [raw]
        : [];
  const seenQuestionIds = new Set<string>();
  const questions: OrlaDecisionQuestion[] = [];
  for (let i = 0; i < rawQuestions.length; i += 1) {
    const parsed = parseQuestion(rawQuestions[i], id, i);
    if (!parsed) continue;
    let uniqueId = parsed.id;
    while (seenQuestionIds.has(uniqueId)) {
      uniqueId = `${parsed.id}-${i + 1}`;
    }
    seenQuestionIds.add(uniqueId);
    questions.push(uniqueId === parsed.id ? parsed : { ...parsed, id: uniqueId });
  }
  if (questions.length === 0) return null;

  return {
    id,
    title,
    ...(subtitle ? { subtitle } : {}),
    ...(category ? { category } : {}),
    whatIsHappening,
    ...(whyItMatters ? { whyItMatters } : {}),
    facts,
    questions,
  };
}

/** Parses an `orla-decisions` fenced JSON block into a normalized deck, or null if invalid. */
export function parseOrlaDecisionDeck(code: string): OrlaDecisionDeck | null {
  const trimmed = code.trim();
  if (!trimmed) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const rawSections = Array.isArray(parsed.sections)
    ? parsed.sections
    : Array.isArray(parsed.topics)
      ? parsed.topics
      : [];
  const seenSectionIds = new Set<string>();
  const sections: OrlaDecisionSection[] = [];
  for (let i = 0; i < rawSections.length; i += 1) {
    const section = parseSection(rawSections[i], i);
    if (!section) continue;
    let uniqueId = section.id;
    while (seenSectionIds.has(uniqueId)) {
      uniqueId = `${section.id}-${i + 1}`;
    }
    seenSectionIds.add(uniqueId);
    sections.push(uniqueId === section.id ? section : { ...section, id: uniqueId });
  }
  if (sections.length === 0) return null;

  const title = asNonEmptyString(parsed.title) ?? "Decisions waiting on you";
  const intro = asNonEmptyString(parsed.intro ?? parsed.subtitle ?? parsed.summary);
  const id = asNonEmptyString(parsed.id) ?? `deck-${hashOrlaDecisionCode(trimmed)}`;

  return {
    id,
    title,
    ...(intro ? { intro } : {}),
    sections,
  };
}

export function answerKeyForQuestion(sectionId: string, questionId: string): string {
  return `${sectionId}::${questionId}`;
}

export function isOrlaQuestionAnswered(
  draft: OrlaQuestionAnswerDraft | undefined,
  question: OrlaDecisionQuestion,
): boolean {
  if (!draft) return false;
  const validIds = new Set(question.options.map((option) => option.id));
  const hasSelectedOption = draft.selectedOptionIds.some((id) => validIds.has(id));
  return hasSelectedOption || draft.note.trim().length > 0;
}

export function deriveOrlaDeckProgress(
  deck: OrlaDecisionDeck,
  answers: OrlaDecisionAnswerMap,
): OrlaDeckProgress {
  let answeredSectionCount = 0;
  let partialOrAnsweredSectionCount = 0;
  let answeredQuestionCount = 0;
  let totalQuestionCount = 0;
  const bySectionId: Record<string, OrlaSectionProgress> = {};

  for (const section of deck.sections) {
    let sectionAnswered = 0;
    for (const question of section.questions) {
      totalQuestionCount += 1;
      const draft = answers[answerKeyForQuestion(section.id, question.id)];
      if (isOrlaQuestionAnswered(draft, question)) {
        sectionAnswered += 1;
        answeredQuestionCount += 1;
      }
    }
    const isComplete = sectionAnswered === section.questions.length;
    const hasAnyAnswer = sectionAnswered > 0;
    if (isComplete) answeredSectionCount += 1;
    if (hasAnyAnswer) partialOrAnsweredSectionCount += 1;
    bySectionId[section.id] = {
      sectionId: section.id,
      answeredCount: sectionAnswered,
      totalCount: section.questions.length,
      isComplete,
      hasAnyAnswer,
    };
  }

  return {
    answeredSectionCount,
    partialOrAnsweredSectionCount,
    totalSectionCount: deck.sections.length,
    answeredQuestionCount,
    totalQuestionCount,
    allComplete: totalQuestionCount > 0 && answeredQuestionCount === totalQuestionCount,
    hasAnyAnswer: answeredQuestionCount > 0,
    bySectionId,
  };
}

export function summarizeSectionAnswers(
  section: OrlaDecisionSection,
  answers: OrlaDecisionAnswerMap,
): ReadonlyArray<string> {
  const summaries: string[] = [];
  for (const question of section.questions) {
    const draft = answers[answerKeyForQuestion(section.id, question.id)];
    if (!draft) continue;
    const optionMap = new Map(question.options.map((option) => [option.id, option.label]));
    const picked = draft.selectedOptionIds
      .map((id) => optionMap.get(id))
      .filter((label): label is string => label !== undefined);
    const note = draft.note.trim();
    if (picked.length === 0 && !note) continue;
    const choiceText = picked.join(", ");
    if (choiceText && note) {
      summaries.push(`${choiceText} (Note: ${note})`);
    } else if (choiceText) {
      summaries.push(choiceText);
    } else {
      summaries.push(`Note: "${note}"`);
    }
  }
  return summaries;
}

/** Formats Christine's selected choices and optional notes into a clear plain-English message for Orla. */
export function formatOrlaDecisionReply(
  deck: OrlaDecisionDeck,
  answers: OrlaDecisionAnswerMap,
): string | null {
  const lines: string[] = [];
  const skippedTitles: string[] = [];

  for (const section of deck.sections) {
    const sectionLines: string[] = [];
    for (const question of section.questions) {
      const draft = answers[answerKeyForQuestion(section.id, question.id)];
      if (!isOrlaQuestionAnswered(draft, question) || !draft) continue;
      const optionMap = new Map(question.options.map((option) => [option.id, option.label]));
      const picked = draft.selectedOptionIds
        .map((id) => optionMap.get(id))
        .filter((label): label is string => label !== undefined);
      const note = draft.note.trim();

      sectionLines.push(`- **${question.question}**`);
      if (picked.length > 0) {
        sectionLines.push(
          `  - ${picked.length === 1 ? "Decision" : "Decisions"}: ${picked.map((label) => `**${label}**`).join(", ")}`,
        );
      }
      if (note.length > 0) {
        sectionLines.push(`  - Note: ${note}`);
      }
    }
    if (sectionLines.length > 0) {
      lines.push(`### ${section.title}`, ...sectionLines, "");
    } else {
      skippedTitles.push(section.title);
    }
  }

  if (lines.length === 0) return null;

  const header = `Here are my decisions for **${deck.title}**:\n\n`;
  const footer =
    skippedTitles.length > 0 ? `\n_Leaving for later: ${skippedTitles.join(", ")}_` : "";
  return `${header}${lines.join("\n").trimEnd()}${footer}`;
}

export function toggleOrlaOption(
  current: OrlaQuestionAnswerDraft | undefined,
  optionId: string,
  multiSelect: boolean,
): OrlaQuestionAnswerDraft {
  const existingIds = current?.selectedOptionIds ?? [];
  const note = current?.note ?? "";
  if (multiSelect) {
    const nextIds = existingIds.includes(optionId)
      ? existingIds.filter((id) => id !== optionId)
      : [...existingIds, optionId];
    return { selectedOptionIds: nextIds, note };
  }
  const nextIds = existingIds.length === 1 && existingIds[0] === optionId ? [] : [optionId];
  return { selectedOptionIds: nextIds, note };
}
