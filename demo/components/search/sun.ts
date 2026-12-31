import { placeFrom } from "@open-deltat/examples/lib/places";

// How light it is outside, at a place, at a time of a day. The search paints its day with this, so the
// colours have to be true: a winter afternoon in Cologne is dark by five.

const RAD = Math.PI / 180;
const J2000 = Date.UTC(2000, 0, 1, 12);

/** Degrees above the horizon, negative at night. Good to about a degree, which no one can see. */
export function sunAltitude(lat: number, lon: number, ms: number): number {
  const days = (ms - J2000) / 86_400_000;
  const anomaly = (357.529 + 0.98560028 * days) * RAD;
  const longitude = (280.459 + 0.98564736 * days + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly)) * RAD;
  const tilt = 23.439 * RAD;
  const declination = Math.asin(Math.sin(tilt) * Math.sin(longitude));
  const ascension = Math.atan2(Math.cos(tilt) * Math.sin(longitude), Math.cos(longitude));
  const sidereal = (280.46061837 + 360.98564737 * days + lon) * RAD;
  const hourAngle = sidereal - ascension;
  return Math.asin(Math.sin(lat * RAD) * Math.sin(declination) + Math.cos(lat * RAD) * Math.cos(declination) * Math.cos(hourAngle)) / RAD;
}

export type Rgb = readonly [number, number, number];
export interface Sky {
  /** Overhead, and down at the horizon. */
  readonly high: Rgb;
  readonly low: Rgb;
}

/**
 * What the sky looks like with the sun this high: night, the three twilights, low sun, full day.
 * As deep as a clear sky is, so that light on it stands out at noon as well as at midnight: white is
 * at least 3:1 on every one of them (day-line.test.ts).
 */
const NIGHT: Sky & { readonly altitude: number } = { altitude: -18, high: [12, 17, 46], low: [21, 28, 72] };
const FROM_NIGHT: readonly (typeof NIGHT)[] = [
  { altitude: -10, high: [17, 26, 68], low: [40, 46, 104] },
  { altitude: -5, high: [29, 40, 92], low: [88, 62, 112] },
  { altitude: -1, high: [48, 66, 124], low: [178, 86, 72] },
  { altitude: 3, high: [62, 96, 150], low: [196, 112, 66] },
  { altitude: 9, high: [52, 108, 170], low: [108, 124, 150] },
  { altitude: 20, high: [36, 104, 182], low: [62, 128, 192] },
  { altitude: 60, high: [18, 92, 190], low: [38, 118, 206] },
];

/** For a place nobody knows: neither day nor night. */
export const NO_LIGHT: Sky = { high: [91, 98, 112], low: [91, 98, 112] };

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

export const skyAt = (altitude: number): Sky =>
  FROM_NIGHT.reduce((below, above) => {
    if (altitude <= below.altitude) return below;
    const t = Math.min(1, (altitude - below.altitude) / (above.altitude - below.altitude));
    return { altitude: Math.min(altitude, above.altitude), high: mix(below.high, above.high, t), low: mix(below.low, above.low, t) };
  }, NIGHT);

const channel = (c: number) => (c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
const luminance = ([r, g, b]: Rgb) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
/** How well white reads on a colour, as WCAG counts it. */
export const whiteOn = (colour: Rgb): number => 1.05 / (luminance(colour) + 0.05);

export const css = ([r, g, b]: Rgb): string => `rgb(${Math.round(r)} ${Math.round(g)} ${Math.round(b)})`;

/** A day at a place the search knows. Null for one it does not, which then has no light of its own. */
export interface Daylight {
  readonly altitudeAt: (minute: number) => number;
  readonly skyOf: (minute: number) => Sky;
  /** At a moment of any day. */
  readonly skyWhen: (ms: number) => Sky;
}

/**
 * The clock there is not known, only the position. Most people look near themselves, so their own
 * clock is taken where it can be right, and the one the longitude suggests everywhere else.
 */
export function clockOffsetHours(lon: number, visitorOffset: number): number {
  return Math.abs(lon / 15 - visitorOffset) <= 2.5 ? visitorOffset : Math.round(lon / 15);
}

export function daylight(near: string, day: string, visitorOffset: number): Daylight | null {
  const place = placeFrom(near);
  const midnight = Date.parse(day);
  if (!place || !Number.isFinite(midnight)) return null;
  const start = midnight - clockOffsetHours(place.lon, visitorOffset) * 3_600_000;
  const altitudeAt = (minute: number) => sunAltitude(place.lat, place.lon, start + minute * 60_000);
  return { altitudeAt, skyOf: (minute) => skyAt(altitudeAt(minute)), skyWhen: (ms) => skyAt(sunAltitude(place.lat, place.lon, ms)) };
}
