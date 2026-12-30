import type { Sql } from "postgres";
import { ulid } from "ulid";
import { chunk } from "./chunk.js";
import { sqlstateOf } from "./errors.js";
import type { Rule } from "./types.js";

/** What deltat answers when the rule to delete is not there. */
const UNDEFINED_OBJECT = "42704";

/**
 * How many rules replaceOpenHours sends in one statement. deltat takes 1000, but up to 0.5.0 it flushes
 * the disk for each one, and whatever shares the connection waits for the whole statement.
 */
const RULES_AT_ONCE = 100;

export class Rules {
  constructor(private readonly sql: Sql) {}

  /**
   * Create one or more rules in a single round-trip. `blocking` defaults to false (an open-hours
   * window); a blocking rule subtracts from availability. Takes an array, unlike `Resources.create`
   * which is single-item. Times are Unix ms over `[start, end)`.
   */
  async create(
    items: {
      resourceId: string;
      start: number;
      end: number;
      blocking?: boolean;
    }[]
  ): Promise<Rule[]> {
    if (items.length === 0) return [];

    const rules: Rule[] = items.map((item) => ({
      id: ulid(),
      resourceId: item.resourceId,
      start: item.start,
      end: item.end,
      blocking: item.blocking ?? false,
    }));

    if (rules.length === 1) {
      const r = rules[0];
      await this
        .sql`INSERT INTO rules (id, resource_id, start, "end", blocking) VALUES (${r.id}, ${r.resourceId}, ${r.start}, ${r.end}, ${r.blocking})`;
    } else {
      // One multi-row INSERT: deltat now honors multi-row rule inserts (BatchInsertRules), so a
      // 90-day schedule projection is a single round-trip instead of one INSERT per rule.
      const params: (string | number | boolean)[] = [];
      const valueRows: string[] = [];
      for (const r of rules) {
        const i = params.length;
        params.push(r.id, r.resourceId, r.start, r.end, r.blocking);
        valueRows.push(`($${i + 1}, $${i + 2}, $${i + 3}, $${i + 4}, $${i + 5})`);
      }
      await this.sql.unsafe(
        `INSERT INTO rules (id, resource_id, start, "end", blocking) VALUES ${valueRows.join(", ")}`,
        params
      );
    }

    return rules;
  }

  /**
   * Make `segments` a resource's non-blocking (open-hours) rules, the cal.com-style "save my weekly
   * hours". Only the difference is written: a segment that is already there keeps its rule and its id,
   * and time that is open before and after never closes in between. New rules are created before old
   * ones are deleted, so a mid-run failure leaves the previous hours, with some of the new ones beside
   * them, never an empty schedule. Blocking rules and bookings are untouched; callers expand their own
   * recurrence first. Returns the open-hours rules as they are now.
   */
  async replaceOpenHours(
    resourceId: string,
    segments: { start: number; end: number }[]
  ): Promise<Rule[]> {
    const spanOf = (s: { start: number; end: number }) => `${s.start}-${s.end}`;
    const open = (await this.get(resourceId)).filter((r) => !r.blocking);
    const wanted = new Map(segments.map((s) => [spanOf(s), s]));
    const kept = new Map(open.filter((r) => wanted.has(spanOf(r))).map((r) => [spanOf(r), r]));
    const missing = [...wanted].filter(([span]) => !kept.has(span)).map(([, s]) => s);
    const stale = open.filter((r) => kept.get(spanOf(r)) !== r);

    // One statement at a time. deltat writes the rules of one resource one after the other whatever is
    // sent, and hundreds of statements at once fill every connection of the pool, so that everybody
    // else's reads and bookings wait until the last one is done.
    const createAll = async (spans: { start: number; end: number }[]): Promise<Rule[]> => {
      const created: Rule[] = [];
      for (const some of chunk(spans, RULES_AT_ONCE)) {
        created.push(...(await this.create(some.map((s) => ({ resourceId, start: s.start, end: s.end })))));
      }
      return created;
    };
    const mine = [...kept.values(), ...(await createAll(missing))];
    for (const { id } of stale) {
      await this.delete(id).catch((err: unknown) => {
        if (sqlstateOf(err) !== UNDEFINED_OBJECT) throw err; // another save deleted it first
      });
    }
    // Two saves at once with nothing in common would each delete what the other kept. Whoever deletes
    // last looks last, so that at least one of the two weeks is complete at the end.
    const there = stale.length > 0 ? new Set((await this.get(resourceId)).map((r) => r.id)) : null;
    const lost = there ? mine.filter((r) => !there.has(r.id)) : [];
    return [...mine.filter((r) => !lost.includes(r)), ...(await createAll(lost))].sort((a, b) => a.start - b.start);
  }

  /** Overwrite a rule's window and blocking flag by id. */
  async update(
    id: string,
    opts: { start: number; end: number; blocking: boolean }
  ): Promise<void> {
    await this.sql.unsafe(
      `UPDATE rules SET start = $1, "end" = $2, blocking = $3 WHERE id = $4`,
      [opts.start, opts.end, opts.blocking, id]
    );
  }

  /** Delete a rule by id. */
  async delete(id: string): Promise<void> {
    await this.sql`DELETE FROM rules WHERE id = ${id}`;
  }

  /** All rules for a resource, open-hours and blocking alike. */
  async get(resourceId: string): Promise<Rule[]> {
    const rows = await this
      .sql`SELECT * FROM rules WHERE resource_id = ${resourceId}`;
    return rows.map(mapRule);
  }
}

function mapRule(row: Record<string, unknown>): Rule {
  return {
    id: String(row.id),
    resourceId: String(row.resource_id),
    start: Number(row.start),
    end: Number(row.end),
    blocking: row.blocking === true || row.blocking === "t",
  };
}
