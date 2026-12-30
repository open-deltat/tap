import { movedStores } from "@open-deltat/examples/lib/data-files";
import { moveBack } from "@open-deltat/examples/lib/move-files";

// Before you start a version of the site from before tap.sqlite: writes everything back into the JSON
// files which that version reads, and puts the database aside. Stop the site first. If it still runs,
// it takes no more bookings from this moment on. The steps are in the guide:
// https://delt.at/docs/self-host#going-back-to-an-older-version
//
//   bun run scripts/back-to-files.ts

const aside = moveBack(movedStores(process.env));
if (aside.length === 0) {
  console.log("There is no tap.sqlite here, so there is nothing to write back.");
} else {
  console.log(`Everything is in the JSON files again. Start the older version now.
The database is in ${aside.join(" and ")}. It has people's names in it: delete it once the older version runs well.`);
}
