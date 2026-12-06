import { useSlackEmoji } from "./emoji";

/** A Slack shortcode as its emoji, the workspace's custom image, or `:name:` when unknown. */
export function SlackEmoji({
  name,
  size = "inline",
}: {
  readonly name: string;
  /** `large` is the big preview in reaction tooltips. */
  readonly size?: "inline" | "large";
}) {
  const emoji = useSlackEmoji();
  const glyph = emoji.glyph(name);
  if (glyph !== undefined) {
    return (
      <span
        role="img"
        aria-label={name}
        className={size === "large" ? "text-5xl leading-none" : undefined}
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
          size === "large" ? "size-12 object-contain" : "inline-block size-5 align-text-bottom"
        }
      />
    );
  }
  return <span className="text-muted-foreground">:{name}:</span>;
}
