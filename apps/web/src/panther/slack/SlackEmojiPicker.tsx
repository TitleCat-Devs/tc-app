import { LegendList, type LegendListRef } from "@legendapp/list/react";
import {
  Building2Icon,
  FlagIcon,
  HeartIcon,
  LeafIcon,
  LightbulbIcon,
  PlaneIcon,
  SearchIcon,
  SmileIcon,
  TrophyIcon,
  UtensilsIcon,
  type LucideIcon,
} from "lucide-react";
import { useRef, useState, type ReactElement, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";

import { QUICK_REACTIONS, emojiFor, useEmojiPickerData, type PickerEmoji } from "./emoji";
import { useSlack } from "./slackContext";
import {
  recordEmojiUse,
  setSkinTone,
  useComposerPrefs,
  type ComposerPrefs,
} from "./slackComposerPrefs";

const COLUMNS = 9;
const ROW_HEIGHT = 36;
const HEADER_HEIGHT = 30;
const MAX_RESULTS = 180;

/** Slack's fixed "Getting Work Done" set. */
const WORK_EMOJI = [
  "white_check_mark",
  "eyes",
  "raised_hands",
  "pray",
  "heavy_plus_sign",
  "clap",
  "bulb",
  "dart",
  "wave",
  "+1",
  "tada",
  "one",
  "two",
  "three",
  "mega",
  "white_circle",
  "large_blue_circle",
  "red_circle",
  "cool",
  "ok",
  "sos",
  "rotating_light",
  "rocket",
  "fire",
  "heart",
  "100",
];

const TONE_HANDS = ["✋", "✋🏻", "✋🏼", "✋🏽", "✋🏾", "✋🏿"];

interface Cell {
  /** The name to insert, with a skin tone when one applies. */
  readonly name: string;
  readonly glyph: string | null;
  readonly url: string | null;
}

type Row =
  | {
      readonly kind: "header";
      readonly key: string;
      readonly section: string;
      readonly label: string;
    }
  | {
      readonly kind: "cells";
      readonly key: string;
      readonly section: string;
      readonly cells: ReadonlyArray<Cell>;
    };

const TABS: ReadonlyArray<{ key: string; label: string; icon: LucideIcon }> = [
  { key: "frequent", label: "Search and frequently used", icon: SearchIcon },
  { key: "people", label: "Smileys & People", icon: SmileIcon },
  { key: "nature", label: "Animals & Nature", icon: LeafIcon },
  { key: "food", label: "Food & Drink", icon: UtensilsIcon },
  { key: "travel", label: "Travel & Places", icon: PlaneIcon },
  { key: "activities", label: "Activities", icon: TrophyIcon },
  { key: "objects", label: "Objects", icon: LightbulbIcon },
  { key: "symbols", label: "Symbols", icon: HeartIcon },
  { key: "flags", label: "Flags", icon: FlagIcon },
  { key: "custom", label: "Custom", icon: Building2Icon },
];

function toCell(emoji: PickerEmoji, tone: number): Cell {
  if (emoji.skins !== null && tone > 1) {
    return { name: `${emoji.name}::skin-tone-${tone}`, glyph: emoji.skins[tone - 2]!, url: null };
  }
  return { name: emoji.name, glyph: emoji.glyph, url: null };
}

function pushSection(rows: Row[], section: string, label: string, cells: ReadonlyArray<Cell>) {
  if (cells.length === 0) return;
  rows.push({ kind: "header", key: `${section}-header`, section, label });
  for (let index = 0; index < cells.length; index += COLUMNS) {
    rows.push({
      kind: "cells",
      key: `${section}-${index}`,
      section,
      cells: cells.slice(index, index + COLUMNS),
    });
  }
}

/** Slack's emoji picker: category tabs, search, Frequently Used, custom emoji and skin tone. */
function SlackEmojiPicker({ onPick }: { readonly onPick: (name: string) => void }) {
  const { directory } = useSlack();
  const data = useEmojiPickerData();
  const prefs = useComposerPrefs();
  const [query, setQuery] = useState("");
  const [hovered, setHovered] = useState<Cell | null>(null);
  const [activeSection, setActiveSection] = useState("frequent");
  const [choosingTone, setChoosingTone] = useState(false);
  const listRef = useRef<LegendListRef | null>(null);

  const byName = new Map<string, PickerEmoji>();
  for (const category of data.categories ?? []) {
    for (const emoji of category.emoji) byName.set(emoji.name, emoji);
  }
  const customUrls = new Map(data.custom.map((emoji) => [emoji.name, emoji.url]));
  const cellFor = (name: string): Cell | null => {
    const emoji = byName.get(name);
    if (emoji !== undefined) return toCell(emoji, prefs.skinTone);
    const url = customUrls.get(name);
    if (url !== undefined) return { name, glyph: null, url };
    const glyph = emojiFor(name);
    return glyph === undefined ? null : { name, glyph, url: null };
  };
  const cellsFor = (names: ReadonlyArray<string>) =>
    names.map(cellFor).filter((cell): cell is Cell => cell !== null);

  const rows = buildRows({ query, prefs, data, cellsFor, customUrls });
  const firstCell = rows.find((row) => row.kind === "cells")?.cells[0];

  const pick = (cell: Cell) => {
    recordEmojiUse(cell.name);
    onPick(cell.name);
  };
  const onHover = useStableCallback(setHovered);
  const onCellPick = useStableCallback(pick);

  const jumpTo = (section: string) => {
    setQuery("");
    setActiveSection(section);
    const index = buildRows({ query: "", prefs, data, cellsFor, customUrls }).findIndex(
      (row) => row.section === section,
    );
    if (index !== -1) void listRef.current?.scrollToIndex({ index, animated: false });
  };

  return (
    <div className="flex w-88 max-w-full flex-col">
      <div role="tablist" aria-label="Emoji categories" className="flex border-b px-1.5">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const selected = query === "" ? activeSection === tab.key : tab.key === "frequent";
          return (
            <Tooltip key={tab.key}>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-label={tab.label}
                    disabled={tab.key === "custom" && data.custom.length === 0}
                    onClick={() => jumpTo(tab.key)}
                    className={cn(
                      "flex h-9 flex-1 cursor-pointer items-center justify-center border-b-2 text-muted-foreground transition-colors hover:text-foreground disabled:cursor-default disabled:opacity-40",
                      selected ? "border-primary text-foreground" : "border-transparent",
                    )}
                  />
                }
              >
                <Icon className="size-4" />
              </TooltipTrigger>
              <TooltipPopup side="top">{tab.label}</TooltipPopup>
            </Tooltip>
          );
        })}
      </div>
      <div className="p-2">
        <Input
          size="sm"
          autoFocus
          placeholder="Search all emoji"
          aria-label="Search all emoji"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && firstCell !== undefined) {
              event.preventDefault();
              pick(firstCell);
            }
          }}
        />
      </div>
      <LegendList<Row>
        ref={listRef}
        data={rows}
        keyExtractor={(row) => row.key}
        getItemType={(row) => row.kind}
        estimatedItemSize={ROW_HEIGHT}
        getFixedItemSize={(row) => (row.kind === "header" ? HEADER_HEIGHT : ROW_HEIGHT)}
        drawDistance={ROW_HEIGHT * 6}
        onViewableItemsChanged={({ viewableItems }) => {
          const first = viewableItems.find((token) => token.isViewable)?.item;
          if (first !== undefined && query === "") setActiveSection(first.section);
        }}
        renderItem={({ item: row }) =>
          row.kind === "header" ? (
            <div className="flex h-7.5 items-end px-1 pb-1 font-medium text-muted-foreground text-xs">
              {row.label}
            </div>
          ) : (
            <div className="flex h-9">
              {row.cells.map((cell) => (
                <EmojiCell key={cell.name} cell={cell} onHover={onHover} onPick={onCellPick} />
              ))}
            </div>
          )
        }
        className="h-72 overscroll-y-contain px-2"
      />
      {rows.length === 0 ? (
        <p className="px-4 pb-6 text-center text-muted-foreground text-sm">
          {data.categories === null ? "Loading emoji…" : "No emoji match that search."}
        </p>
      ) : null}
      <div className="flex h-12 items-center gap-2 border-t px-3">
        {choosingTone ? (
          <div role="radiogroup" aria-label="Skin tone" className="flex flex-1 justify-between">
            {TONE_HANDS.map((hand, index) => (
              <button
                key={hand}
                type="button"
                role="radio"
                aria-checked={prefs.skinTone === index + 1}
                aria-label={index === 0 ? "Default skin tone" : `Skin tone ${index + 1}`}
                onClick={() => {
                  setSkinTone(index + 1);
                  setChoosingTone(false);
                }}
                className={cn(
                  "flex size-8 cursor-pointer items-center justify-center rounded-md text-xl hover:bg-accent",
                  prefs.skinTone === index + 1 && "bg-accent",
                )}
              >
                {hand}
              </button>
            ))}
          </div>
        ) : hovered !== null ? (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <EmojiGlyph cell={hovered} large />
            <span className="truncate font-medium text-sm">:{hovered.name}:</span>
          </div>
        ) : (
          <>
            {directory.identity.url ? (
              <Button
                size="xs"
                variant="outline"
                render={
                  <a
                    href={`${directory.identity.url.replace(/\/$/, "")}/customize/emoji`}
                    target="_blank"
                    rel="noreferrer noopener"
                  />
                }
              >
                Add Emoji
              </Button>
            ) : null}
            <span className="flex-1" />
            <Button size="xs" variant="ghost" onClick={() => setChoosingTone(true)}>
              <span aria-hidden>{TONE_HANDS[prefs.skinTone - 1]}</span>
              Skin Tone
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

function buildRows({
  query,
  prefs,
  data,
  cellsFor,
  customUrls,
}: {
  readonly query: string;
  readonly prefs: ComposerPrefs;
  readonly data: ReturnType<typeof useEmojiPickerData>;
  readonly cellsFor: (names: ReadonlyArray<string>) => Cell[];
  readonly customUrls: ReadonlyMap<string, string>;
}): Row[] {
  const rows: Row[] = [];
  const needle = query.trim().toLowerCase().replaceAll(":", "");
  if (needle !== "") {
    const starts: string[] = [];
    const contains: string[] = [];
    const names = [
      ...(data.categories ?? []).flatMap((category) => category.emoji.map((emoji) => emoji.name)),
      ...customUrls.keys(),
    ];
    for (const name of names) {
      if (name.startsWith(needle)) starts.push(name);
      else if (name.includes(needle)) contains.push(name);
    }
    pushSection(
      rows,
      "frequent",
      "Search results",
      cellsFor([...starts, ...contains].slice(0, MAX_RESULTS)),
    );
    return rows;
  }
  const frequent = prefs.frequent.map(([name]) => name);
  for (const name of QUICK_REACTIONS) {
    if (frequent.length >= COLUMNS * 2) break;
    if (!frequent.includes(name)) frequent.push(name);
  }
  pushSection(rows, "frequent", "Frequently Used", cellsFor(frequent));
  pushSection(rows, "frequent", "Getting Work Done", cellsFor(WORK_EMOJI));
  for (const category of data.categories ?? []) {
    pushSection(
      rows,
      category.key,
      category.label,
      cellsFor(category.emoji.map((emoji) => emoji.name)),
    );
  }
  pushSection(rows, "custom", "Custom", cellsFor([...customUrls.keys()]));
  return rows;
}

function EmojiGlyph({ cell, large = false }: { readonly cell: Cell; readonly large?: boolean }) {
  if (cell.url !== null) {
    return (
      <img
        src={cell.url}
        alt=""
        loading="lazy"
        className={cn("object-contain", large ? "size-8" : "size-6")}
      />
    );
  }
  return <span className={cn("leading-none", large ? "text-3xl" : "text-2xl")}>{cell.glyph}</span>;
}

function EmojiCell({
  cell,
  onHover,
  onPick,
}: {
  readonly cell: Cell;
  readonly onHover: (cell: Cell | null) => void;
  readonly onPick: (cell: Cell) => void;
}) {
  return (
    <button
      type="button"
      aria-label={`:${cell.name}:`}
      onClick={() => onPick(cell)}
      onMouseEnter={() => onHover(cell)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(cell)}
      className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-md hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
    >
      <EmojiGlyph cell={cell} />
    </button>
  );
}

/**
 * The emoji picker in a popover. `trigger` is the button that opens it; the picker closes after a
 * pick. Message rows use this for reactions.
 */
export function SlackEmojiPopover({
  trigger,
  children,
  onPick,
  side = "top",
  align = "start",
  open,
  onOpenChange,
}: {
  readonly trigger: ReactElement;
  /** The trigger's content, such as its icon. */
  readonly children?: ReactNode;
  readonly onPick: (name: string) => void;
  readonly side?: "top" | "bottom" | "left" | "right";
  readonly align?: "start" | "center" | "end";
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}) {
  const [ownOpen, setOwnOpen] = useState(false);
  const isOpen = open ?? ownOpen;
  const setOpen = (next: boolean) => {
    setOwnOpen(next);
    onOpenChange?.(next);
  };
  return (
    <Popover open={isOpen} onOpenChange={setOpen}>
      <PopoverTrigger render={trigger}>{children}</PopoverTrigger>
      <PopoverPopup padding="none" side={side} align={align}>
        {isOpen ? (
          <SlackEmojiPicker
            onPick={(name) => {
              setOpen(false);
              onPick(name);
            }}
          />
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}
