import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import { dirname } from "path";
import type { ResourceMeta } from "./schemas";

// Only the stadium's seed still writes here, and nothing reads it: a seed runs once, so whatever it
// leaves outside Δt is gone after a restart. What Δt does not keep about an example is in its structure.ts.

const STORE_PATH = process.env.STORE_PATH ?? "./data/web-store.json";

const meta = new Map<string, ResourceMeta>();

interface StoreData {
  resourceMeta: [string, ResourceMeta][];
}

try {
  if (existsSync(STORE_PATH)) {
    const raw = readFileSync(STORE_PATH, "utf-8");
    const data = JSON.parse(raw);
    if (data.resourceMeta) {
      for (const [k, v] of data.resourceMeta) meta.set(k, v);
    } else if (data.resources) {
      for (const [k, v] of data.resources) {
        meta.set(k, { slotMinutes: v.slotMinutes ?? 60, price: v.price ?? null });
      }
    }
  }
} catch {
  // Corrupt or missing: start fresh
}

function flush(): void {
  try {
    const dir = dirname(STORE_PATH);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const data: StoreData = {
      resourceMeta: Array.from(meta.entries()),
    };
    writeFileSync(STORE_PATH, JSON.stringify(data));
  } catch (err) {
    console.error("Failed to persist store:", err);
  }
}

export function set(id: string, m: ResourceMeta): void {
  meta.set(id, m);
  flush();
}
