import { useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "@/lib/i18n";
import { describeError } from "@/lib/ipc";
import { ServiceKeyDialog, type KeyService } from "./ServiceKeyDialog";
import { PaneGroup, PaneRow, paneButtonClass } from "./settingsControls";

/** Services used with the user's own key, as a group of rows: each says whether it's connected and
 *  asks for its key, or forgets it. `children` go first, for what needs no key. */
export function ServiceKeysGroup<Id extends string>({
  title,
  services,
  connectedServices,
  connect,
  disconnect,
  children,
}: {
  title?: string;
  services: readonly (KeyService & { id: Id; desc: string })[];
  /** Which ones have a key saved. */
  connectedServices: () => Promise<Id[]>;
  connect: (id: Id, key: string) => Promise<void>;
  disconnect: (id: Id) => Promise<void>;
  children?: ReactNode;
}) {
  const t = useTranslations();
  // Null until it's known: a connected service must not offer Connect for a moment.
  const [connected, setConnected] = useState<Id[] | null>(null);
  const [asking, setAsking] = useState<Id | null>(null);
  const [busy, setBusy] = useState<Id | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    connectedServices()
      .then((c) => !gone && setConnected(c))
      .catch((e) => {
        if (gone) return;
        setConnected([]);
        setError(describeError(e, t));
      });
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read once; a language change doesn't change it
  }, []);

  const forget = async (id: Id) => {
    setBusy(id);
    setError(null);
    try {
      await disconnect(id);
      setConnected((c) => (c ?? []).filter((s) => s !== id));
    } catch (e) {
      setError(describeError(e, t));
    } finally {
      setBusy(null);
    }
  };

  const asked = services.find((s) => s.id === asking);

  return (
    <PaneGroup title={title}>
      {children}
      {services.map(({ id, name, desc }) => {
        const on = connected?.includes(id) ?? false;
        return (
          <PaneRow
            key={id}
            label={name}
            desc={
              <span className="flex items-center gap-1.5">
                {on && <span className="size-1.5 shrink-0 rounded-full bg-green-500" />}
                {on ? t.settings.providerConnected : desc}
              </span>
            }
          >
            {connected &&
              (on ? (
                <button type="button" className={paneButtonClass} onClick={() => void forget(id)} disabled={busy === id} aria-label={`${t.settings.disconnect} ${name}`}>
                  {t.settings.disconnect}
                </button>
              ) : (
                <button type="button" className={paneButtonClass} onClick={() => setAsking(id)} aria-label={`${t.settings.connect} ${name}`}>
                  {t.settings.connect}
                </button>
              ))}
          </PaneRow>
        );
      })}
      {error && <p role="alert" className="py-2 text-[14px] text-danger">{error}</p>}
      {asked && (
        <ServiceKeyDialog
          service={asked}
          connect={(key) => connect(asked.id, key)}
          onClose={() => setAsking(null)}
          onConnected={() => {
            setConnected((c) => [...(c ?? []), asked.id]);
            setAsking(null);
            setError(null);
          }}
        />
      )}
    </PaneGroup>
  );
}
