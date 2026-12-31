import { dt } from "../../lib/deltat";
import { ensureGym, type GymCourse } from "./seed";

// The published schedule: the class, when it runs, and how many spots are left, a free count and
// never the capacity denominator or the roster. deltat does no field-level auth (every read sees
// every column), so the trusted edge derives spots-left here and emits only these public fields.
export interface PublicClass {
  id: string;
  title: string;
  start: number;
  end: number;
  spotsLeft: number;
  full: boolean;
}

export interface PublicSchedule {
  /** What the classes were read for. */
  start: number;
  end: number;
  classes: PublicClass[];
}

export interface GymView {
  /** From the first to the last seeded class, never the courses or their capacity: compared with
   *  spotsLeft those would give the roster away. */
  coverage: { start: number; end: number };
  schedule: PublicSchedule;
}

const DAY_MS = 86_400_000;

export async function readSchedule(courses: readonly GymCourse[], start: number, end: number): Promise<PublicSchedule> {
  const perCourse = await Promise.all(
    courses.map(async (course) => {
      const [rules, bookings] = await Promise.all([dt.rules.get(course.id), dt.bookings.get(course.id, { start, end })]);
      return rules
        .filter((rule) => !rule.blocking && rule.end > start && rule.start < end)
        .map((rule): PublicClass => {
          const booked = bookings.filter((b) => b.start < rule.end && b.end > rule.start).length;
          const spotsLeft = Math.max(0, course.capacity - booked);
          return { id: rule.id, title: course.name, start: rule.start, end: rule.end, spotsLeft, full: spotsLeft === 0 };
        });
    })
  );
  return { start, end, classes: perCourse.flat().sort((a, b) => a.start - b.start) };
}

/** Holds the visitor's whole month in every time zone: near the end of a month that is two of them. */
function aroundThisMonth(now: number): { start: number; end: number } {
  const yesterday = new Date(now - DAY_MS);
  const tomorrow = new Date(now + DAY_MS);
  return {
    start: Date.UTC(yesterday.getUTCFullYear(), yesterday.getUTCMonth(), 1) - DAY_MS,
    end: Date.UTC(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth() + 1, 1) + DAY_MS,
  };
}

export async function readGym(): Promise<GymView> {
  const { courses, window: coverage } = await ensureGym();
  const { start, end } = aroundThisMonth(Date.now());
  return { coverage, schedule: await readSchedule(courses, start, end) };
}
