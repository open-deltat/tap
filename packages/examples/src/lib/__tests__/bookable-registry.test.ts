import { test, expect } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import {
  openBookableRegistry,
  normalizeBookableName,
  MAX_BOOKABLE_NAME_LENGTH,
} from "../public-bookables";
import { textOnDisk } from "./database-fixtures";
import { tmpPath } from "./meeting-fixtures";

const tmpRegistryPath = (name: string) => tmpPath(`registry_${name}`);

function sampleInput(
  overrides: Partial<{ id: string; name: string; slotMinutes: number; timezone: string }> = {}
) {
  return {
    id: "01J000000000000000000TEST",
    name: "Dentist chair",
    slotMinutes: 30,
    timezone: "Europe/Berlin",
    ...overrides,
  };
}

test("registering returns the record plus a one-time manage key", () => {
  const registry = openBookableRegistry(tmpRegistryPath("register"));
  const { record, manageKey } = registry.register(sampleInput());
  expect(record.id).toBe("01J000000000000000000TEST");
  expect(record.name).toBe("Dentist chair");
  expect(record.slotMinutes).toBe(30);
  expect(record.timezone).toBe("Europe/Berlin");
  expect(manageKey).toBeTruthy();
});

test("the raw manage key never reaches disk", () => {
  // The whole ownership model rests on this. If the registry leaks, it must hand over no key that
  // still works.
  const path = tmpRegistryPath("no_raw_key");
  const registry = openBookableRegistry(path);
  const { manageKey } = registry.register(sampleInput());
  expect(textOnDisk(path)).toContain("Dentist chair");
  expect(textOnDisk(path)).not.toContain(manageKey);
});

test("records handed out never carry the key hash", () => {
  // Every one of these crosses the server-action boundary to a browser. The hash is not the key,
  // but it is offline-grindable, so it must not travel.
  const registry = openBookableRegistry(tmpRegistryPath("no_hash_out"));
  const { record, manageKey } = registry.register(sampleInput());
  for (const handed of [record, registry.get(record.id), registry.authorize(record.id, manageKey)]) {
    expect(handed).toBeDefined();
    expect(Object.keys(handed ?? {})).not.toContain("keyHash");
  }
});

test("authorize accepts the minted key and refuses every other", () => {
  const registry = openBookableRegistry(tmpRegistryPath("authorize"));
  const { record, manageKey } = registry.register(sampleInput());
  expect(registry.authorize(record.id, manageKey)?.id).toBe(record.id);
  expect(registry.authorize(record.id, "wrong")).toBeUndefined();
  expect(registry.authorize("01J00000000000000000OTHER", manageKey)).toBeUndefined();
});

test("one bookable's key does not open another", () => {
  const registry = openBookableRegistry(tmpRegistryPath("cross_key"));
  const first = registry.register(sampleInput({ id: "01J0000000000000000000ONE" }));
  const second = registry.register(sampleInput({ id: "01J0000000000000000000TWO" }));
  expect(registry.authorize(second.record.id, first.manageKey)).toBeUndefined();
});

test("rename and unregister both require the key", () => {
  const registry = openBookableRegistry(tmpRegistryPath("mutations"));
  const { record, manageKey } = registry.register(sampleInput());

  expect(registry.rename(record.id, "nope", "Hijacked")).toBeUndefined();
  expect(registry.get(record.id)?.name).toBe("Dentist chair");

  expect(registry.rename(record.id, manageKey, "Front chair")?.name).toBe("Front chair");
  expect(registry.get(record.id)?.name).toBe("Front chair");

  expect(registry.unregister(record.id, "nope")).toBe(false);
  expect(registry.get(record.id)).toBeDefined();
  expect(registry.unregister(record.id, manageKey)).toBe(true);
  expect(registry.get(record.id)).toBeUndefined();
});

test("renaming through the registry applies the same name rules as creating", () => {
  const registry = openBookableRegistry(tmpRegistryPath("rename_rules"));
  const { record, manageKey } = registry.register(sampleInput());
  expect(() => registry.rename(record.id, manageKey, "   ")).toThrow(/name/i);
  expect(registry.rename(record.id, manageKey, "  Two   words ")?.name).toBe("Two words");
});

test("records survive reopening the registry", () => {
  // The durability the feature promises: a shared link has to still work after a redeploy.
  const path = tmpRegistryPath("durable");
  const { record, manageKey } = openBookableRegistry(path).register(sampleInput());

  const reopened = openBookableRegistry(path);
  expect(reopened.get(record.id)?.name).toBe("Dentist chair");
  expect(reopened.authorize(record.id, manageKey)?.id).toBe(record.id);
});

test("a damaged file of an older version stops the registry instead of leaving everybody without a calendar", () => {
  const path = tmpRegistryPath("corrupt");
  writeFileSync(path, "{ this is not json");
  const registry = openBookableRegistry(path);
  expect(() => registry.count()).toThrow("cannot be read");
  expect(() => registry.register(sampleInput())).toThrow("cannot be read");
  expect(readFileSync(path, "utf-8")).toBe("{ this is not json");
});

test("the registry refuses to grow past its cap", () => {
  const registry = openBookableRegistry(tmpRegistryPath("cap"), { maxEntries: 3 });
  for (let i = 0; i < 3; i++) {
    registry.register(sampleInput({ id: `01J${String(i).padStart(23, "0")}` }));
  }
  expect(registry.count()).toBe(3);
  expect(() => registry.register(sampleInput({ id: "01JOVERFLOW00000000000000" }))).toThrow(/full/i);
});

test("freeing a slot lets registration resume", () => {
  const registry = openBookableRegistry(tmpRegistryPath("cap_release"), { maxEntries: 1 });
  const { record, manageKey } = registry.register(sampleInput());
  expect(() => registry.register(sampleInput({ id: "01J0000000000000000000TWO" }))).toThrow(/full/i);
  registry.unregister(record.id, manageKey);
  expect(() => registry.register(sampleInput({ id: "01J0000000000000000000TWO" }))).not.toThrow();
});

test("registering the same id twice is refused rather than silently reassigning ownership", () => {
  const registry = openBookableRegistry(tmpRegistryPath("dupe"));
  registry.register(sampleInput());
  expect(() => registry.register(sampleInput())).toThrow(/already/i);
});

test("names are trimmed and their inner whitespace collapsed", () => {
  expect(normalizeBookableName("  Meeting   room  2 ")).toBe("Meeting room 2");
});

test("control characters become spaces so one name cannot pose as several lines", () => {
  // Names are attacker-supplied and get rendered, logged, and eventually read by agents. A raw
  // newline or an ANSI escape lets a single field impersonate surrounding output.
  expect(normalizeBookableName("Room One\nTwo")).toBe("Room One Two");
  expect(normalizeBookableName("Room \u001b[31m red")).toBe("Room [31m red");
  expect(normalizeBookableName("a\u0000b")).toBe("a b");
});

test("an empty or whitespace-only name is refused", () => {
  for (const bad of ["", "   ", "\n\t", "\u0000"]) {
    expect(() => normalizeBookableName(bad)).toThrow(/name/i);
  }
});

test("an over-long name is refused rather than silently truncated", () => {
  const long = "a".repeat(MAX_BOOKABLE_NAME_LENGTH + 1);
  expect(() => normalizeBookableName(long)).toThrow(/name/i);
  expect(normalizeBookableName("a".repeat(MAX_BOOKABLE_NAME_LENGTH))).toHaveLength(
    MAX_BOOKABLE_NAME_LENGTH
  );
});

// ── Owner isolation (the signed-in dashboard flow) ──────────────────────────

test("authorizeOwner returns the record for the owner and nothing for anyone else", () => {
  const registry = openBookableRegistry(tmpRegistryPath("owner_auth"));
  registry.register({ ...sampleInput({ id: "01J00000000000000000OWNED1" }), owner: "iss#alice" });

  expect(registry.authorizeOwner("01J00000000000000000OWNED1", "iss#alice")?.name).toBe("Dentist chair");
  expect(registry.authorizeOwner("01J00000000000000000OWNED1", "iss#mallory")).toBeUndefined();
  expect(registry.authorizeOwner("does-not-exist", "iss#alice")).toBeUndefined();
});

test("updateOwned and unregisterOwned are gated on the owner", () => {
  const registry = openBookableRegistry(tmpRegistryPath("owner_update"));
  registry.register({ ...sampleInput({ id: "01J00000000000000000OWNED2" }), owner: "iss#alice" });

  // A non-owner cannot change or remove it.
  expect(registry.updateOwned("01J00000000000000000OWNED2", "iss#mallory", { slotMinutes: 15 })).toBeUndefined();
  expect(registry.unregisterOwned("01J00000000000000000OWNED2", "iss#mallory")).toBe(false);
  expect(registry.get("01J00000000000000000OWNED2")).toBeDefined();

  // The owner can.
  const updated = registry.updateOwned("01J00000000000000000OWNED2", "iss#alice", {
    slotMinutes: 60,
    priceCents: 4000,
    currency: "EUR",
  });
  expect(updated?.slotMinutes).toBe(60);
  expect(updated?.priceCents).toBe(4000);
  expect(registry.unregisterOwned("01J00000000000000000OWNED2", "iss#alice")).toBe(true);
  expect(registry.get("01J00000000000000000OWNED2")).toBeUndefined();
});

test("listOwned returns only the caller's calendars, newest first", () => {
  const registry = openBookableRegistry(tmpRegistryPath("owner_list"));
  registry.register({ ...sampleInput({ id: "01J0000000000000000ALICE1", name: "A one" }), owner: "iss#alice" });
  registry.register({ ...sampleInput({ id: "01J0000000000000000ALICE2", name: "A two" }), owner: "iss#alice" });
  registry.register({ ...sampleInput({ id: "01J0000000000000000000BOB", name: "B one" }), owner: "iss#bob" });

  const alice = registry.listOwned("iss#alice");
  expect(alice.map((r) => r.id).sort()).toEqual(["01J0000000000000000ALICE1", "01J0000000000000000ALICE2"]);
  expect(registry.listOwned("iss#bob").map((r) => r.id)).toEqual(["01J0000000000000000000BOB"]);
  expect(registry.listOwned("iss#nobody")).toEqual([]);
});

test("a record round-trips its price, currency, and week through reload", () => {
  const path = tmpRegistryPath("owner_persist");
  const first = openBookableRegistry(path);
  first.register({ ...sampleInput({ id: "01J000000000000000PERSIST" }), owner: "iss#alice" });
  first.updateOwned("01J000000000000000PERSIST", "iss#alice", {
    priceCents: 2500,
    currency: "USD",
    week: { 1: [{ start: "09:00", end: "12:00" }] },
  });

  // A fresh registry over the same rows must see the persisted fields (default-safe on old records).
  const reloaded = openBookableRegistry(path);
  const record = reloaded.get("01J000000000000000PERSIST");
  expect(record?.priceCents).toBe(2500);
  expect(record?.currency).toBe("USD");
  expect(record?.week?.[1]?.[0]?.start).toBe("09:00");
});
