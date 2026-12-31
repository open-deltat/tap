import { parseArgs } from "node:util";
import { canonicalPrincipalId } from "@open-deltat/examples/lib/auth-config";
import type { Block } from "@open-deltat/examples/lib/blocks";
import { blocks } from "@open-deltat/examples/lib/blocks-live";
import { bookingDetails } from "@open-deltat/examples/lib/booking-details-live";
import { meetingRequests } from "@open-deltat/examples/lib/meeting-requests-live";

// For whoever runs the site: see who is blocked, block an account, and lift a block. Run it where the
// site runs. The running site goes by it at once.
//
//   bun run scripts/blocks.ts                                    who is blocked now, and until when
//   bun run scripts/blocks.ts who ada@example.org                the accounts that booked or asked with this email
//   bun run scripts/blocks.ts block ACCOUNT --days 7 --note "…"  the note is for you; nobody else reads it
//   bun run scripts/blocks.ts block ACCOUNT                      until you lift it
//   bun run scripts/blocks.ts unblock ACCOUNT                    or an internet address from the list
//
// Somebody who is blocked still sees and cancels what they booked. Another account is somebody new to us.

const DAY_MS = 86_400_000;
const { positionals, values } = parseArgs({ allowPositionals: true, options: { days: { type: "string" }, note: { type: "string" } } });
const [what, whom = ""] = positionals;

const until = ({ until }: Pick<Block, "until">) => (until === null ? "until it is lifted" : `until ${new Date(until).toISOString().slice(0, 16).replace("T", " ")} UTC`);

switch (what) {
  case undefined: {
    const now = blocks.list();
    if (now.length === 0) console.log("Nobody is blocked.");
    now.forEach((b) => console.log(`${b.kind} ${b.id}  ${until(b)}  ${b.note === null ? `by itself, ${b.count} in a row` : `by hand  ${b.note}`}`));
    break;
  }
  case "who": {
    const accounts = [...new Set([...bookingDetails.accountsWith(whom), ...meetingRequests.accountsWith(whom)])];
    if (accounts.length === 0) stop("No account booked or asked for anything with this email.");
    accounts.forEach((account) => console.log(account));
    console.log("People type this email themselves, so look at what the account booked before you block it.");
    break;
  }
  case "block": {
    if (!whom.includes("#")) stop("Give the account as `blocks.ts who EMAIL` prints it.");
    const days = values.days === undefined ? null : Number(values.days);
    if (days !== null && !(days > 0 && days <= 3_650)) stop("--days has to be a number up to 3650. Leave it out to block until you lift it.");
    const end = days === null ? null : Date.now() + days * DAY_MS;
    const account = canonicalPrincipalId(whom);
    blocks.block(account, end, values.note ?? "");
    console.log(`${account} is blocked ${until({ until: end })}.`);
    break;
  }
  case "unblock": {
    if (!blocks.unblock(whom.includes("#") ? canonicalPrincipalId(whom) : whom)) stop(`${whom || "That"} is not blocked.`);
    console.log(`${whom} can book again.`);
    break;
  }
  default:
    stop("Use it like this: blocks.ts [who EMAIL | block ACCOUNT [--days N] [--note TEXT] | unblock ACCOUNT]");
}

function stop(why: string): never {
  console.error(why);
  process.exit(1);
}
