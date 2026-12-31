// Where the names are kept, and whose a site's own name is. Apart from names-live.ts, so that a script
// can read them without opening every store of the running site.

const setting = (name: string) => process.env[name]?.trim() || undefined;

export const namesPath = (): string => setting("TAKEN_NAMES_PATH") ?? "./data/names.json";
export const offlinePath = (): string => setting("OFFLINE_NAMES_PATH") ?? "./data/names-offline.json";

/** Whether this site gives out names. Off until its operator turns it on, because a lent name needs terms. */
export const givesNames = (): boolean => setting("GIVE_NAMES") === "1";

/** The name this site asks for. Undefined for a site that has none. */
export const wantedName = (): string | undefined => setting("DELTAT_NAME");

/** Whose name this site has. Another address only for trying it out. */
export const namesAt = (): string => new URL(setting("DELTAT_NAMES_AT") ?? "https://delt.at").origin;
