import { useGT } from "gt-react";
import { SmileIcon } from "lucide-react";
import { memo, useRef, useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  type ComposerEmoji,
  EMPTY_RECENT_COMPOSER_EMOJIS,
  RECENT_COMPOSER_EMOJIS_KEY,
  recentComposerEmojisSchema,
  rememberComposerEmoji,
  useComposerEmojis,
} from "./composerEmoji";
import { composerFloatingLayerProps } from "./composerEventScope";
import { useComposerMenuState } from "./useComposerMenuState";

export const ComposerEmojiPicker = memo(function ComposerEmojiPicker(props: {
  disabled: boolean;
  onInsert: (emoji: string) => boolean;
}) {
  const gt = useGT();
  const [open, setOpen] = useComposerMenuState(props.disabled);
  const inserted = useRef(false);
  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) inserted.current = false;
        setOpen(nextOpen);
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={<Button variant="ghost-muted" size="icon-sm" />}
              aria-label={gt`Emoji`}
              disabled={props.disabled}
              onPointerDown={(event) => event.preventDefault()}
            >
              <SmileIcon aria-hidden="true" />
            </PopoverTrigger>
          }
        />
        <TooltipPopup>{gt`Emoji`}</TooltipPopup>
      </Tooltip>
      <PopoverPopup
        aria-label={gt`Emoji`}
        {...composerFloatingLayerProps}
        side="top"
        align="start"
        width="md"
        padding="compact"
        finalFocus={() => !inserted.current}
      >
        {open ? (
          <EmojiChoices
            onSelect={(emoji) => {
              if (!props.onInsert(emoji)) return;
              inserted.current = true;
              rememberComposerEmoji(emoji);
              setOpen(false);
            }}
          />
        ) : null}
      </PopoverPopup>
    </Popover>
  );
});

function EmojiChoices({ onSelect }: { onSelect: (emoji: string) => void }) {
  const gt = useGT();
  const { data, isLoading, failed } = useComposerEmojis(true);
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState(0);
  const [recent] = useLocalStorage(
    RECENT_COMPOSER_EMOJIS_KEY,
    EMPTY_RECENT_COMPOSER_EMOJIS,
    recentComposerEmojisSchema,
  );
  const groups = [
    [0, gt`Smileys & emotion`],
    [1, gt`People & body`],
    [3, gt`Animals & nature`],
    [4, gt`Food & drink`],
    [5, gt`Travel & places`],
    [6, gt`Activities`],
    [7, gt`Objects`],
    [8, gt`Symbols`],
    [9, gt`Flags`],
  ] as const;
  const tokens = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const entries = data?.filter((entry) =>
    tokens.length > 0
      ? tokens.every((token) => entry.keywords.includes(token))
      : entry.group === group,
  );
  const recentEntries = recent.flatMap((emoji) => {
    const entry = data?.find((candidate) => candidate.emoji === emoji);
    return entry ? [entry] : [];
  });
  return (
    <div className="flex flex-col gap-2 py-1">
      <Input
        type="search"
        aria-label={gt`Search emoji`}
        placeholder={gt`Search emoji`}
        value={query}
        onValueChange={setQuery}
      />
      {recentEntries.length > 0 && (
        <section aria-label={gt`Recent`}>
          <div className="mb-1 text-xs font-medium text-muted-foreground">{gt`Recent`}</div>
          <EmojiGrid entries={recentEntries} onSelect={onSelect} />
        </section>
      )}
      {tokens.length === 0 && (
        <select
          aria-label={gt`Emoji category`}
          className="h-8 w-full rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring"
          value={group}
          onChange={(event) => setGroup(Number(event.currentTarget.value))}
        >
          {groups.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      )}
      {entries && entries.length > 0 ? (
        <div
          key={tokens.length > 0 ? query : group}
          className="max-h-52 overflow-y-auto overscroll-contain"
        >
          <EmojiGrid entries={entries} onSelect={onSelect} />
        </div>
      ) : (
        <p role="status" className="px-1 py-2 text-sm text-muted-foreground">
          {isLoading
            ? gt`Loading emoji…`
            : failed
              ? gt`Emoji could not load`
              : gt`No matching emoji`}
        </p>
      )}
    </div>
  );
}

function EmojiGrid({
  entries,
  onSelect,
}: {
  entries: ReadonlyArray<ComposerEmoji>;
  onSelect: (emoji: string) => void;
}) {
  return (
    <div className="grid grid-cols-8">
      {entries.map((entry) => (
        <button
          key={entry.emoji}
          type="button"
          aria-label={entry.name}
          className="grid h-9 place-items-center rounded-md text-xl hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          onClick={() => onSelect(entry.emoji)}
        >
          {entry.emoji}
        </button>
      ))}
    </div>
  );
}
