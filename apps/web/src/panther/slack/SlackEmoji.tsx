import { useSlackEmoji } from "./emoji";

/** A Slack shortcode as its emoji, the workspace's custom image, or `:name:` when unknown. */
export function SlackEmoji({
  name,
  size = "inline",
}: {
  readonly name: string;
  /**
   * `text` sits in message text, larger than the letters and centred on them like Slack's;
   * `large` is the big preview in reaction tooltips.
   */
  readonly size?: "inline" | "text" | "large";
}) {
  const emoji = useSlackEmoji();
  const glyph = emoji.glyph(name);
  if (glyph !== undefined) {
    return (
      <span
        role="img"
        aria-label={name}
        className={
          size === "large"
            ? "text-5xl leading-none"
            : size === "text"
              ? "inline-block align-[-0.15em] leading-none"
              : undefined
        }
        // Relative to the surrounding text, which ranges from context lines to headings.
        style={size === "text" ? { fontSize: "1.375em" } : undefined}
      >
        {glyph}
      </span>
    );
  }
  const url = emoji.imageUrl(name);
  if (url !== undefined) {
    return (
      <img
        src={url}
        alt={`:${name}:`}
        loading="lazy"
        className={
          size === "large"
            ? "size-12 object-contain"
            : size === "text"
              ? "inline-block size-[1.375em] object-contain align-[-0.3em]"
              : "inline-block size-5 align-text-bottom"
        }
      />
    );
  }
  return <span className="text-muted-foreground">:{name}:</span>;
}
