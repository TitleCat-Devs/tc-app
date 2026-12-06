import { cn } from "~/lib/utils";

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("") || "?";

const SIZE = {
  xs: "size-4 rounded-sm text-5xs",
  sm: "size-5 rounded-md text-4xs",
  md: "size-9 rounded-lg text-xs",
} as const;

export function SlackAvatar({
  name,
  image,
  size = "md",
}: {
  readonly name: string;
  readonly image: string | undefined;
  readonly size?: keyof typeof SIZE;
}) {
  if (image) {
    return (
      <img
        src={image}
        alt=""
        loading="lazy"
        className={cn("shrink-0 bg-muted object-cover", SIZE[size])}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center bg-accent font-semibold text-muted-foreground",
        SIZE[size],
        size === "xs" && "text-transparent",
      )}
    >
      {initials(name)}
    </span>
  );
}
