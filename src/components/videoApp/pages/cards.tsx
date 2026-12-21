import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The templates' and the library's cards: five to a row in the 920 px column, fewer in a narrow
 *  window. The ones out of sight aren't drawn: the whole library is over three hundred. */
export function CardGrid({ children }: { children: ReactNode }) {
  return <ul className="grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-3">{children}</ul>;
}

export function CardItem({ children, className, ...rest }: React.LiHTMLAttributes<HTMLLIElement>) {
  return (
    <li {...rest} className={cn("group relative min-w-0 overflow-hidden rounded-[8px] border border-bg-300 bg-bg-100 transition-colors focus-within:border-text-400 hover:border-text-400 [contain-intrinsic-size:auto_152px] [content-visibility:auto]", className)}>
      {children}
    </li>
  );
}

/** A card's button: its picture, over the name and a line about it. */
export function CardButton({ picture, name, line, menu, ...rest }: { picture: ReactNode; name: string; line: string; /** It opens a menu. */ menu?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" aria-haspopup={menu ? "menu" : undefined} {...rest} className="block w-full min-w-0 text-left outline-none disabled:cursor-default">
      {/* A drawing: its sample words are no part of the card's name. */}
      <span aria-hidden className="relative block aspect-video overflow-hidden">{picture}</span>
      <span className="block px-2.5 pb-2 pt-[7px]">
        <span className="block truncate text-[12.5px] font-medium leading-[18px] text-text-100">{name}</span>
        <span className="mt-0.5 block truncate text-[11.5px] leading-4 text-text-400">{line}</span>
      </span>
    </button>
  );
}
