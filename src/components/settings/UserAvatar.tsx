import { userInitials, type AuthUser } from "@/lib/auth";
import { chosenAvatarUrl, useChosenAvatar } from "@/lib/userAvatar";
import { cn } from "@/lib/utils";

/** The user's picture: the avatar or photo chosen in Settings › Account, else the account's own
 *  picture, else the initials (or `fallback`) on the accent colour. */
export function UserAvatar({
  user,
  className,
  fallback = "?",
  own = true,
}: {
  user: Pick<AuthUser, "email" | "name" | "picture"> | null;
  className?: string;
  fallback?: string;
  /** False for someone else's (a shared artifact's people): their account picture or initials,
   *  never the avatar this user chose. */
  own?: boolean;
}) {
  const chosenAvatar = chosenAvatarUrl(useChosenAvatar());
  const chosen = own ? chosenAvatar : null;
  const src = chosen ?? user?.picture;
  if (src) {
    return (
      <img
        src={src}
        alt=""
        className={cn("shrink-0 rounded-full object-cover", className)}
        referrerPolicy="no-referrer"
        draggable={false}
      />
    );
  }
  return (
    <span className={cn("inline-flex shrink-0 items-center justify-center rounded-full bg-accent font-[450] text-white", className)}>
      {user ? userInitials(user) : fallback}
    </span>
  );
}
