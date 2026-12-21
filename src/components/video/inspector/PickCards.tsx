import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface PickCard<T extends string> {
  id: T;
  name: string;
  picture: (playing: boolean) => ReactNode;
}

/** A section's quick choices, four in a row with a picture each. One that moves plays under the pointer, or with
 *  the focus on it from the keyboard. */
export function PickCards<T extends string>({ label, value, cards, onPick, box }: { label: string; value: T | null; cards: PickCard<T>[]; onPick: (id: T) => void; /** The picture's height. */ box: string }) {
  const [over, setOver] = useState<T | null>(null);
  return (
    <div role="radiogroup" aria-label={label} className="grid grid-cols-4 gap-1.5">
      {cards.map(({ id, name, picture }) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={value === id}
          onClick={() => onPick(id)}
          onMouseEnter={() => setOver(id)}
          onMouseLeave={() => setOver(null)}
          onFocus={(e) => e.currentTarget.matches(":focus-visible") && setOver(id)}
          onBlur={() => setOver(null)}
          className={cn("group min-w-0 text-[11px] outline-none", value === id ? "text-text-100" : "text-text-300 hover:text-text-100")}
        >
          {/* The name says it all: the letters of a picture aren't part of it. */}
          <span
            aria-hidden
            className={cn(
              "relative mb-1.5 block overflow-hidden rounded-[6px] group-focus-visible:ring-2 group-focus-visible:ring-accent",
              box,
              value === id && "outline-2 outline-offset-1 outline-accent",
            )}
          >
            {picture(over === id)}
          </span>
          <span className="block truncate">{name}</span>
        </button>
      ))}
    </div>
  );
}
