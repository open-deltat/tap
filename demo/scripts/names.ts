import { parseArgs } from "node:util";
import { writeJsonFile } from "@open-deltat/examples/lib/json-file";
import { readNames, readOffline, takenOffline, takenOnline } from "@open-deltat/examples/lib/name-registry";
import { namesPath, offlinePath } from "@open-deltat/examples/lib/name-settings";

// For whoever runs delt.at: see who has which name, and take one offline. It only writes the list of
// what is offline. The running site reads that within a second and closes the connection.
//
//   bun run scripts/names.ts                                  every name, and what is offline
//   bun run scripts/names.ts offline club --note "phishing"   the name; its owner may choose another
//   bun run scripts/names.ts offline club --owner --note "…"  the name, and no other for this key or account
//   bun run scripts/names.ts online club                      undo either
//
// A blocked owner can come back: a server with a new key file, or another account, is somebody new to us.

const GUESTS = "Bookings stay with the owner, on their server or in their account. A guest can no longer see or cancel one at this address and has to ask the owner directly. The page says that.";
const COMES_BACK = "The key or account that had it gets no other name. With a new key file or another account the same person can still take one, so look at new names now and then.";

const { positionals, values } = parseArgs({ allowPositionals: true, options: { note: { type: "string" }, owner: { type: "boolean" } } });
const [what, name = ""] = positionals;
const [names, offline] = [readNames(namesPath()), readOffline(offlinePath())];
const day = (at: number) => new Date(at).toISOString().slice(0, 16).replace("T", " ");

switch (what) {
  case undefined: {
    for (const { name, holder, seenAt, givenUpAt } of names) {
      const who = holder.kind === "server" ? `server ${holder.key}` : `account ${holder.account}`;
      console.log(`${name}  ${who}  ${givenUpAt === null ? `last seen ${day(seenAt).slice(0, 10)}` : `given up ${day(givenUpAt)}`}`);
    }
    offline.names.forEach((o) => console.log(`OFFLINE ${o.name}  since ${day(o.at)}  ${o.note}`));
    offline.holders.forEach((o) => console.log(`${o.holder.kind === "server" ? "KEY" : "ACCOUNT"} OF ${o.name} gets no name  since ${day(o.at)}  ${o.note}`));
    break;
  }
  case "offline": {
    const next = takenOffline({ offline, names, name, owner: values.owner === true, note: values.note ?? "", at: Date.now() });
    if (typeof next === "string") stop(next);
    writeJsonFile(offlinePath(), next);
    console.log(`${name} is offline, and nobody else can have it. ${values.owner ? COMES_BACK : "Its owner can choose another name."}\n${GUESTS}`);
    break;
  }
  case "online": {
    const next = takenOnline(offline, name);
    if (next === null) stop(`${name || "That"} is not offline.`);
    writeJsonFile(offlinePath(), next);
    console.log(`${name} can be used again. A server that has it connects by itself within a minute.`);
    break;
  }
  default:
    stop("Use it like this: names.ts [offline NAME [--owner] --note TEXT | online NAME]");
}

function stop(why: string): never {
  console.error(why);
  process.exit(1);
}
