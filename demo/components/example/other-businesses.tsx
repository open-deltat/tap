import { Folded, RowLink } from "./folded";

/** What the guide's table "Which level is what" comes to with the two levels a calendar has here. */
const SET_UP = [
  ["Salon, garage, courts", "One calendar, with each person, lift or court on it"],
  ["Gym", "A calendar for each class, with its number of places"],
  ["Cinema", "A calendar for each screen, with its seats"],
  ["Car park", "One calendar, with its number of spots"],
] as const;

/** How to set up what is neither of the two examples. */
export const OtherBusinesses = () => (
  <Folded title="How a salon, gym, cinema or car park is set up">
    <dl>
      {SET_UP.map(([business, calendars]) => (
        <div key={business} className="flex flex-col gap-x-6 border-t border-dt-line px-5 py-3 text-[15px] sm:flex-row sm:px-6">
          <dt className="font-medium text-dt-ink sm:w-48 sm:shrink-0">{business}</dt>
          <dd className="text-pretty text-dt-ink-2">{calendars}</dd>
        </div>
      ))}
    </dl>
    <RowLink label="Read how to set up yours" href="/docs/guides/nested-resources" />
  </Folded>
);
