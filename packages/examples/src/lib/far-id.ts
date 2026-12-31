import { nameProblem } from "./name-rules";

// A calendar, table or seat on somebody else's server, as this site's pages and actions know it:
// `club~01ARZ…`. The name in front says which server to ask, so one booking page serves both.

/** Crockford base32: the shape of every id deltat mints. Rejects a probe before it reaches the kernel. */
const ID_SHAPE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
export const isDeltatId = (text: string): boolean => ID_SHAPE.test(text);

const BETWEEN = "~";

export interface FarId {
  readonly name: string;
  readonly id: string;
}

export const farId = (name: string, id: string): string => `${name}${BETWEEN}${id}`;

/** Several of one server's, picked together. Null for this site's own, and for a mix of two servers, which nobody can hold in one step. */
export function readFarIds(texts: readonly string[]): { readonly name: string; readonly ids: readonly string[] } | null {
  const read = texts.map(readFarId);
  const name = read[0]?.name;
  const ids = read.flatMap((far) => (far && far.name === name ? far.id : []));
  return name !== undefined && ids.length === texts.length ? { name, ids } : null;
}

/** Null for an id of this site's own, and for anything else. */
export function readFarId(text: string): FarId | null {
  const [name = "", id = "", ...rest] = text.split(BETWEEN);
  return rest.length === 0 && isDeltatId(id) && nameProblem(name) === null ? { name, id } : null;
}
