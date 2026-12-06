import { useSlackEmoji } from "./emoji";

/** A Slack shortcode as its emoji, the workspace's custom image, or `:name:` when unknown. */
export function SlackEmoji({ name }: { readonly name: string }) {
  const emoji = useSlackEmoji();
  const glyph = emoji.glyph(name);
  if (glyph !== undefined) {
    return (
      <span role="img" aria-label={name}>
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
        className="inline-block size-5 align-text-bottom"
      />
    );
  }
  return <span className="text-muted-foreground">:{name}:</span>;
}
