import { useEffect, useSyncExternalStore } from "react";

import { workspaceRequest } from "../titlecat/workspaceApi";

// The emoji people use most, available before Slack's full shortcode set (iamcal, the set Slack
// itself uses) and the workspace's custom emoji finish loading.
const EMOJI: Readonly<Record<string, string>> = {
  "+1": "👍",
  thumbsup: "👍",
  "-1": "👎",
  thumbsdown: "👎",
  white_check_mark: "✅",
  heavy_check_mark: "✔️",
  ballot_box_with_check: "☑️",
  x: "❌",
  heavy_multiplication_x: "✖️",
  eyes: "👀",
  pray: "🙏",
  raised_hands: "🙌",
  clap: "👏",
  wave: "👋",
  ok_hand: "👌",
  muscle: "💪",
  point_up: "☝️",
  point_right: "👉",
  point_left: "👈",
  point_down: "👇",
  v: "✌️",
  crossed_fingers: "🤞",
  handshake: "🤝",
  fist: "✊",
  facepunch: "👊",
  punch: "👊",
  writing_hand: "✍️",
  heart: "❤️",
  orange_heart: "🧡",
  yellow_heart: "💛",
  green_heart: "💚",
  blue_heart: "💙",
  purple_heart: "💜",
  black_heart: "🖤",
  broken_heart: "💔",
  sparkling_heart: "💖",
  fire: "🔥",
  tada: "🎉",
  confetti_ball: "🎊",
  rocket: "🚀",
  star: "⭐",
  star2: "🌟",
  sparkles: "✨",
  zap: "⚡",
  boom: "💥",
  "100": "💯",
  warning: "⚠️",
  rotating_light: "🚨",
  no_entry: "⛔",
  no_entry_sign: "🚫",
  question: "❓",
  grey_question: "❔",
  exclamation: "❗",
  heavy_exclamation_mark: "❗",
  bangbang: "‼️",
  bulb: "💡",
  memo: "📝",
  pencil: "📝",
  pencil2: "✏️",
  pushpin: "📌",
  round_pushpin: "📍",
  paperclip: "📎",
  link: "🔗",
  lock: "🔒",
  unlock: "🔓",
  key: "🔑",
  mag: "🔍",
  mag_right: "🔎",
  calendar: "📆",
  date: "📅",
  spiral_calendar_pad: "🗓️",
  clock: "🕐",
  hourglass: "⌛",
  hourglass_flowing_sand: "⏳",
  alarm_clock: "⏰",
  stopwatch: "⏱️",
  email: "📧",
  envelope: "✉️",
  inbox_tray: "📥",
  outbox_tray: "📤",
  package: "📦",
  chart_with_upwards_trend: "📈",
  chart_with_downwards_trend: "📉",
  bar_chart: "📊",
  clipboard: "📋",
  file_folder: "📁",
  open_file_folder: "📂",
  page_facing_up: "📄",
  bookmark: "🔖",
  books: "📚",
  computer: "💻",
  desktop_computer: "🖥️",
  iphone: "📱",
  phone: "☎️",
  telephone_receiver: "📞",
  bell: "🔔",
  no_bell: "🔕",
  loudspeaker: "📢",
  mega: "📣",
  speech_balloon: "💬",
  thought_balloon: "💭",
  moneybag: "💰",
  dollar: "💵",
  money_with_wings: "💸",
  credit_card: "💳",
  gift: "🎁",
  trophy: "🏆",
  medal: "🏅",
  first_place_medal: "🥇",
  dart: "🎯",
  checkered_flag: "🏁",
  triangular_flag_on_post: "🚩",
  construction: "🚧",
  hammer: "🔨",
  wrench: "🔧",
  hammer_and_wrench: "🛠️",
  gear: "⚙️",
  bug: "🐛",
  robot_face: "🤖",
  coffee: "☕",
  beer: "🍺",
  beers: "🍻",
  pizza: "🍕",
  cake: "🍰",
  birthday: "🎂",
  balloon: "🎈",
  sunny: "☀️",
  cloud: "☁️",
  umbrella: "☔",
  snowflake: "❄️",
  rainbow: "🌈",
  ocean: "🌊",
  earth_americas: "🌎",
  globe_with_meridians: "🌐",
  house: "🏠",
  office: "🏢",
  car: "🚗",
  airplane: "✈️",
  palm_tree: "🌴",
  seedling: "🌱",
  herb: "🌿",
  four_leaf_clover: "🍀",
  cat: "🐱",
  dog: "🐶",
  unicorn_face: "🦄",
  see_no_evil: "🙈",
  hear_no_evil: "🙉",
  speak_no_evil: "🙊",
  smile: "😄",
  smiley: "😃",
  grinning: "😀",
  grin: "😁",
  laughing: "😆",
  satisfied: "😆",
  sweat_smile: "😅",
  joy: "😂",
  rolling_on_the_floor_laughing: "🤣",
  slightly_smiling_face: "🙂",
  upside_down_face: "🙃",
  wink: "😉",
  blush: "😊",
  innocent: "😇",
  heart_eyes: "😍",
  star_struck: "🤩",
  kissing_heart: "😘",
  yum: "😋",
  stuck_out_tongue: "😛",
  stuck_out_tongue_winking_eye: "😜",
  zany_face: "🤪",
  hugging_face: "🤗",
  hugs: "🤗",
  thinking_face: "🤔",
  thinking: "🤔",
  shushing_face: "🤫",
  zipper_mouth_face: "🤐",
  raised_eyebrow: "🤨",
  face_with_raised_eyebrow: "🤨",
  neutral_face: "😐",
  expressionless: "😑",
  no_mouth: "😶",
  smirk: "😏",
  unamused: "😒",
  face_with_rolling_eyes: "🙄",
  roll_eyes: "🙄",
  grimacing: "😬",
  relieved: "😌",
  pensive: "😔",
  sleepy: "😪",
  sleeping: "😴",
  mask: "😷",
  nerd_face: "🤓",
  sunglasses: "😎",
  partying_face: "🥳",
  confused: "😕",
  worried: "😟",
  slightly_frowning_face: "🙁",
  open_mouth: "😮",
  astonished: "😲",
  flushed: "😳",
  pleading_face: "🥺",
  cry: "😢",
  sob: "😭",
  scream: "😱",
  disappointed: "😞",
  sweat: "😓",
  weary: "😩",
  tired_face: "😫",
  triumph: "😤",
  rage: "😡",
  angry: "😠",
  exploding_head: "🤯",
  skull: "💀",
  clown_face: "🤡",
  ghost: "👻",
  alien: "👽",
  poop: "💩",
  hankey: "💩",
  shrug: "🤷",
  man_shrugging: "🤷‍♂️",
  woman_shrugging: "🤷‍♀️",
  facepalm: "🤦",
  face_palm: "🤦",
  bow: "🙇",
  raising_hand: "🙋",
  ok_woman: "🙆",
  no_good: "🙅",
  salute: "🫡",
  saluting_face: "🫡",
  melting_face: "🫠",
  heart_hands: "🫶",
  white_circle: "⚪",
  red_circle: "🔴",
  large_blue_circle: "🔵",
  large_green_circle: "🟢",
  large_yellow_circle: "🟡",
  large_orange_circle: "🟠",
  black_circle: "⚫",
  arrow_right: "➡️",
  arrow_left: "⬅️",
  arrow_up: "⬆️",
  arrow_down: "⬇️",
  arrows_counterclockwise: "🔄",
  repeat: "🔁",
  heavy_plus_sign: "➕",
  heavy_minus_sign: "➖",
  new: "🆕",
  free: "🆓",
  sos: "🆘",
  information_source: "ℹ️",
  copyright: "©️",
  registered: "®️",
  tm: "™️",
  one: "1️⃣",
  two: "2️⃣",
  three: "3️⃣",
  four: "4️⃣",
  five: "5️⃣",
  pause_button: "⏸️",
  arrow_forward: "▶️",
  black_square_for_stop: "⏹️",
  speaker: "🔈",
  mute: "🔇",
  headphones: "🎧",
  musical_note: "🎵",
  movie_camera: "🎥",
  camera: "📷",
  tv: "📺",
  video_game: "🎮",
  art: "🎨",
};

const SKIN_TONES: Readonly<Record<string, string>> = {
  "skin-tone-2": "🏻",
  "skin-tone-3": "🏼",
  "skin-tone-4": "🏽",
  "skin-tone-5": "🏾",
  "skin-tone-6": "🏿",
};

let standard: ReadonlyMap<string, string> | null = null;
let custom: ReadonlyMap<string, string> | null = null;
let loading = false;
const listeners = new Set<() => void>();

export interface EmojiMatch {
  readonly name: string;
  readonly glyph: string | null;
  readonly url: string | null;
}

export interface SlackEmojiLookup {
  readonly glyph: (name: string) => string | undefined;
  readonly imageUrl: (name: string) => string | undefined;
  /** Standard and workspace emoji whose name contains the query. */
  readonly search: (query: string, limit: number) => ReadonlyArray<EmojiMatch>;
}

function searchAll(query: string, limit: number): EmojiMatch[] {
  const matches: EmojiMatch[] = searchEmoji(query, limit).map(([name, glyph]) => ({
    name,
    glyph,
    url: null,
  }));
  const needle = query.toLowerCase().replaceAll(":", "");
  for (const [name, value] of custom ?? []) {
    if (matches.length >= limit) break;
    if (value.startsWith("alias:") || !name.includes(needle)) continue;
    matches.push({ name, glyph: null, url: value });
  }
  return matches;
}

const makeLookup = (): SlackEmojiLookup => ({
  glyph: (name) => emojiFor(name),
  imageUrl: (name) => customEmojiUrl(name),
  search: searchAll,
});

// A new object each time more emoji load, so memoized renders that read it recompute.
let lookup = makeLookup();

function changed() {
  lookup = makeLookup();
  for (const listener of listeners) listener();
}

function glyphFromHexcode(hexcode: string): string {
  const points = hexcode.split("-").map((part) => Number.parseInt(part, 16));
  const glyph = String.fromCodePoint(...points);
  // Single BMP symbols like ❤ (2764) default to text style without the emoji variation selector.
  return points.length === 1 && points[0]! < 0x1f000 ? `${glyph}\uFE0F` : glyph;
}

/** Loads Slack's full shortcode set and the workspace's custom emoji, once per session. */
function loadSlackEmoji() {
  if (loading) return;
  loading = true;
  void import("emojibase-data/en/shortcodes/iamcal.json").then(({ default: shortcodes }) => {
    const map = new Map<string, string>();
    for (const [hexcode, names] of Object.entries(
      shortcodes as Record<string, string | string[]>,
    )) {
      const glyph = glyphFromHexcode(hexcode);
      for (const name of typeof names === "string" ? [names] : names) map.set(name, glyph);
    }
    standard = map;
    changed();
  });
  // emoji.list needs the emoji:read scope; without it custom names keep rendering as `:name:`.
  void workspaceRequest<{ readonly ok?: boolean; readonly emoji?: Record<string, string> }>({
    service: "slack",
    path: "emoji.list",
  }).then(
    (response) => {
      if (!response.emoji) return;
      custom = new Map(Object.entries(response.emoji));
      changed();
    },
    () => undefined,
  );
}

/** Emoji lookups that update once Slack's full set and the custom emoji have loaded. */
export function useSlackEmoji(): SlackEmojiLookup {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the one-time emoji download; no React state is set
  useEffect(loadSlackEmoji, []);
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => lookup,
  );
}

/** Unicode for a Slack shortcode such as `+1` or `+1::skin-tone-3`, or undefined when unknown. */
export function emojiFor(name: string): string | undefined {
  const [base = "", tone] = name.split("::");
  const alias = custom?.get(base);
  const glyph =
    EMOJI[base] ??
    standard?.get(base) ??
    (alias?.startsWith("alias:") ? emojiFor(alias.slice("alias:".length)) : undefined);
  if (glyph === undefined) return undefined;
  const modifier = tone === undefined ? undefined : SKIN_TONES[tone];
  return modifier === undefined ? glyph : glyph.replace("\uFE0F", "") + modifier;
}

/** Image URL of a workspace custom emoji, following Slack's `alias:` entries. */
function customEmojiUrl(name: string, depth = 0): string | undefined {
  const value = custom?.get(name.split("::")[0] ?? "");
  if (value === undefined || depth > 3) return undefined;
  return value.startsWith("alias:")
    ? customEmojiUrl(value.slice("alias:".length), depth + 1)
    : value;
}

export function searchEmoji(
  query: string,
  limit: number,
): ReadonlyArray<readonly [string, string]> {
  const needle = query.toLowerCase().replaceAll(":", "");
  const seen = new Set<string>();
  const results: Array<readonly [string, string]> = [];
  const entries = [...Object.entries(EMOJI), ...(standard?.entries() ?? [])];
  for (const [name, glyph] of entries) {
    if (!name.includes(needle) || seen.has(glyph)) continue;
    seen.add(glyph);
    results.push([name, glyph]);
    if (results.length === limit) break;
  }
  return results;
}

export interface PickerEmoji {
  /** Slack shortcode without a skin tone. */
  readonly name: string;
  readonly glyph: string;
  /** Glyphs for Slack skin tones 2–6, when the emoji takes one. */
  readonly skins: ReadonlyArray<string> | null;
}

export interface EmojiCategory {
  readonly key: string;
  readonly label: string;
  readonly emoji: ReadonlyArray<PickerEmoji>;
}

interface CompactEmoji {
  readonly group?: number;
  readonly hexcode: string;
  readonly order?: number;
  readonly unicode: string;
  readonly skins?: ReadonlyArray<{ readonly hexcode: string; readonly unicode: string }>;
}

// Emojibase groups, merged into Slack's picker tabs; group 2 (skin tone swatches) is left out.
const CATEGORY_GROUPS: ReadonlyArray<{ key: string; label: string; groups: number[] }> = [
  { key: "people", label: "Smileys & People", groups: [0, 1] },
  { key: "nature", label: "Animals & Nature", groups: [3] },
  { key: "food", label: "Food & Drink", groups: [4] },
  { key: "travel", label: "Travel & Places", groups: [5] },
  { key: "activities", label: "Activities", groups: [6] },
  { key: "objects", label: "Objects", groups: [7] },
  { key: "symbols", label: "Symbols", groups: [8] },
  { key: "flags", label: "Flags", groups: [9] },
];

const TONE_MODIFIERS = ["1F3FB", "1F3FC", "1F3FD", "1F3FE", "1F3FF"];

let catalog: ReadonlyArray<EmojiCategory> | null = null;
let catalogLoading = false;

/** Picker categories, loaded on first use from emojibase with Slack's (iamcal) shortcodes. */
function loadCatalog() {
  if (catalogLoading) return;
  catalogLoading = true;
  void Promise.all([
    import("emojibase-data/en/compact.json"),
    import("emojibase-data/en/shortcodes/iamcal.json"),
  ]).then(([{ default: compact }, { default: shortcodes }]) => {
    const names = shortcodes as Record<string, string | string[]>;
    const byGroup = new Map<number, Array<PickerEmoji & { order: number }>>();
    for (const entry of compact as unknown as ReadonlyArray<CompactEmoji>) {
      if (entry.group === undefined || entry.group === 2) continue;
      const shortcode = names[entry.hexcode];
      const name = typeof shortcode === "string" ? shortcode : shortcode?.[0];
      if (name === undefined) continue;
      // Slack's skin tones apply one tone to the whole emoji, including two-person ones.
      const toned = new Map<string, string>();
      for (const skin of entry.skins ?? []) {
        const modifiers = new Set(
          skin.hexcode.split("-").filter((part) => TONE_MODIFIERS.includes(part)),
        );
        if (modifiers.size === 1) toned.set([...modifiers][0]!, skin.unicode);
      }
      const tones = TONE_MODIFIERS.map((modifier) => toned.get(modifier));
      const skins = tones.every((tone) => tone !== undefined) ? (tones as string[]) : null;
      const list = byGroup.get(entry.group) ?? [];
      list.push({ name, glyph: emojiFor(name) ?? entry.unicode, skins, order: entry.order ?? 0 });
      byGroup.set(entry.group, list);
    }
    catalog = CATEGORY_GROUPS.map(({ key, label, groups }) => ({
      key,
      label,
      emoji: groups
        .flatMap((group) => byGroup.get(group) ?? [])
        .sort((a, b) => a.order - b.order)
        .map(({ order: _order, ...emoji }) => emoji),
    }));
    changed();
  });
}

export interface EmojiPickerData {
  readonly categories: ReadonlyArray<EmojiCategory> | null;
  /** Workspace custom emoji that are images, not aliases, by name. */
  readonly custom: ReadonlyArray<{ readonly name: string; readonly url: string }>;
}

let pickerData: EmojiPickerData = { categories: null, custom: [] };
let pickerCustomSource: ReadonlyMap<string, string> | null = null;

function pickerSnapshot(): EmojiPickerData {
  if (pickerData.categories !== catalog || pickerCustomSource !== custom) {
    pickerCustomSource = custom;
    pickerData = {
      categories: catalog,
      custom: [...(custom ?? [])]
        .filter(([, url]) => !url.startsWith("alias:"))
        .map(([name, url]) => ({ name, url }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }
  return pickerData;
}
/** The picker's categories and custom emoji, loading both on first use. */
export function useEmojiPickerData(): EmojiPickerData {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the one-time emoji downloads; no React state is set
  useEffect(() => {
    loadSlackEmoji();
    loadCatalog();
  }, []);
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, pickerSnapshot);
}

/** Image URL of a workspace custom emoji, or undefined when it isn't one. */
export function customEmojiImage(name: string): string | undefined {
  return customEmojiUrl(name);
}

export const QUICK_REACTIONS = [
  "+1",
  "white_check_mark",
  "eyes",
  "pray",
  "raised_hands",
  "joy",
  "heart",
  "tada",
] as const;
