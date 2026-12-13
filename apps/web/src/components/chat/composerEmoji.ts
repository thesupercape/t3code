import emojiDataUrl from "emojibase-data/en/compact.json?url";
import emojiShortcodesUrl from "emojibase-data/en/shortcodes/github.json?url";
import * as Schema from "effect/Schema";
import { useEffect, useState } from "react";
import { writeLocalStorageValue } from "~/hooks/useLocalStorage";

export const RECENT_COMPOSER_EMOJIS_KEY = "t3code:composer-recent-emojis";
export const recentComposerEmojisSchema = Schema.Array(Schema.String);
export const EMPTY_RECENT_COMPOSER_EMOJIS: ReadonlyArray<string> = [];
const RECENT_LIMIT = 8;

export function rememberComposerEmoji(emoji: string) {
  writeLocalStorageValue(
    RECENT_COMPOSER_EMOJIS_KEY,
    (recent) => [emoji, ...recent.filter((value) => value !== emoji)].slice(0, RECENT_LIMIT),
    EMPTY_RECENT_COMPOSER_EMOJIS,
    recentComposerEmojisSchema,
  );
}

interface EmojiData {
  readonly group?: number;
  readonly hexcode: string;
  readonly label: string;
  readonly tags?: ReadonlyArray<string>;
  readonly unicode: string;
}

type EmojiShortcodes = Readonly<Record<string, string | ReadonlyArray<string>>>;

export interface ComposerEmoji {
  readonly emoji: string;
  readonly name: string;
  readonly group: number;
  readonly aliases: ReadonlyArray<string>;
  readonly keywords: string;
}

async function fetchEmojiJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Emoji data request failed (${response.status})`);
  return response.json();
}

let catalog: ReadonlyArray<ComposerEmoji> | undefined;
let pendingCatalog: Promise<ReadonlyArray<ComposerEmoji>> | undefined;

function loadEmojiCatalog() {
  pendingCatalog ??= Promise.all([
    fetchEmojiJson<ReadonlyArray<EmojiData>>(emojiDataUrl),
    fetchEmojiJson<EmojiShortcodes>(emojiShortcodesUrl),
  ]).then(
    ([data, shortcodes]) => {
      catalog = data.flatMap((entry) => {
        if (entry.group === undefined || entry.group === 2) return [];
        const shortcode = shortcodes[entry.hexcode];
        const aliases = typeof shortcode === "string" ? [shortcode] : (shortcode ?? []);
        return [
          {
            emoji: entry.unicode,
            name: entry.label,
            group: entry.group,
            aliases: typeof aliases === "string" ? [aliases] : aliases,
            keywords: [entry.label, ...(entry.tags ?? []), ...aliasesToWords(aliases)]
              .join(" ")
              .toLowerCase(),
          },
        ];
      });
      return catalog;
    },
    (error: unknown) => {
      pendingCatalog = undefined;
      throw error;
    },
  );
  return pendingCatalog;
}

function aliasesToWords(aliases: string | ReadonlyArray<string>) {
  return (typeof aliases === "string" ? [aliases] : aliases).map((alias) =>
    alias.replaceAll("_", " "),
  );
}

export function useComposerEmojis(enabled: boolean) {
  const [data, setData] = useState(catalog);
  const [failed, setFailed] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the shared catalog only while a picker or shortcode needs it
  useEffect(() => {
    if (!enabled || data) return;
    let cancelled = false;
    void loadEmojiCatalog().then(
      (entries) => {
        if (!cancelled) setData(entries);
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [enabled, data]);
  return { data, isLoading: enabled && !data && !failed, failed: failed && !data };
}

export function matchComposerEmojiShortcodes(data: ReadonlyArray<ComposerEmoji>, query: string) {
  const name = query.toLowerCase();
  return data
    .flatMap((entry) => {
      const alias =
        entry.aliases.find((value) => value === name) ??
        entry.aliases.find((value) => value.startsWith(name));
      return alias === undefined ? [] : [{ entry, alias }];
    })
    .sort((a, b) => Number(b.alias === name) - Number(a.alias === name))
    .slice(0, 12);
}
