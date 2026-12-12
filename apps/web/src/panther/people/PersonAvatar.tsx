import { useState } from "react";

import { cn } from "../../lib/utils";

const SIZES = { sm: "size-[1.125rem] text-3xs", md: "size-6 text-2xs", lg: "size-8 text-xs" };

function initials(name: string, single: boolean) {
  const words = name.split("@", 1)[0]?.match(/[\p{L}\p{N}]+/gu) ?? [];
  const first = words[0]?.[0] ?? "?";
  return (first + (!single && words.length > 1 ? (words.at(-1)?.[0] ?? "") : "")).toUpperCase();
}

export function PersonAvatar({
  name,
  photo,
  size = "lg",
  mine = false,
}: {
  readonly name: string;
  readonly photo?: string | undefined;
  readonly size?: keyof typeof SIZES;
  readonly mine?: boolean;
}) {
  const [failedPhoto, setFailedPhoto] = useState<string | null>(null);
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full font-semibold",
        SIZES[size],
        mine ? "bg-muted text-muted-foreground" : "bg-info/12 text-info-foreground",
      )}
    >
      {photo && photo !== failedPhoto ? (
        <img
          alt=""
          src={photo}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailedPhoto(photo)}
          className="size-full object-cover"
        />
      ) : (
        initials(name, size === "sm")
      )}
    </span>
  );
}
