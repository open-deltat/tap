import { changeName } from "@open-deltat/examples/lib/name-link";
import { nameProblem } from "@open-deltat/examples/lib/name-rules";
import { namesAt } from "@open-deltat/examples/lib/name-settings";
import { signingKey } from "@open-deltat/examples/lib/signing-key-live";

// Takes a name at delt.at for this site, or changes the one it has. Started by self-host/name.sh, which
// also writes the new name down. Prints the new address and nothing else, or says why nothing changed.
//
//   bun run scripts/name.ts club

const [name = "", ...more] = process.argv.slice(2);
const problem = more.length > 0 ? "Use it like this: name.ts club" : nameProblem(name);
const changed = problem === null ? await changeName({ site: namesAt(), key: await signingKey(), name }) : { ok: false as const, error: problem };
if (changed.ok) console.log(changed.address);
else console.error(changed.error);
process.exit(changed.ok ? 0 : 1);
