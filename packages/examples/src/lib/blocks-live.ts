import { openBlocks, type Blocks } from "./blocks";
import { contactHere } from "./own-site";
import { trustsProxy } from "./address-block";

// One per process, on globalThis for the registry's reason (public-registry.ts).
const shared = globalThis as typeof globalThis & { __deltatBlocks?: Blocks };

export const blocks: Blocks = (shared.__deltatBlocks ??= openBlocks(process.env.BLOCKS_PATH?.trim() || "./data/blocks.json", { contact: contactHere, knowsAddresses: trustsProxy }));
