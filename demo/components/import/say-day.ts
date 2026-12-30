/** A calendar day such as 2027-01-04 in words. It has no time zone, so none may shift it. */
export const sayDay = (day: string): string =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(`${day}T00:00:00Z`));
