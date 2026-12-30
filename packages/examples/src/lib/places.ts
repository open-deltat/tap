import { isLatitude, isLongitude } from "./listings";
import type { LatLon } from "./geo-grid";

// Where someone means, worked out here: a city from this list, or coordinates. Nothing a person
// types about their whereabouts is sent to a map or geocoding service.
//
// The positions are city centres to two decimals (about 1 km). They were written for this file, not
// copied from a dataset, so no one else's licence applies to them.

interface City extends LatLon {
  readonly name: string;
  /** What else people call it. */
  readonly also?: readonly string[];
}

export const CITIES: readonly City[] = [
  { name: "Aachen", lat: 50.78, lon: 6.08 },
  { name: "Amsterdam", lat: 52.37, lon: 4.9 },
  { name: "Athens", also: ["Athina"], lat: 37.98, lon: 23.73 },
  { name: "Augsburg", lat: 48.37, lon: 10.9 },
  { name: "Barcelona", lat: 41.39, lon: 2.17 },
  { name: "Basel", lat: 47.56, lon: 7.59 },
  { name: "Belfast", lat: 54.6, lon: -5.93 },
  { name: "Berlin", lat: 52.52, lon: 13.4 },
  { name: "Bern", lat: 46.95, lon: 7.45 },
  { name: "Bielefeld", lat: 52.02, lon: 8.53 },
  { name: "Birmingham", lat: 52.48, lon: -1.9 },
  { name: "Bochum", lat: 51.48, lon: 7.22 },
  { name: "Bonn", lat: 50.74, lon: 7.1 },
  { name: "Boston", lat: 42.36, lon: -71.06 },
  { name: "Bratislava", lat: 48.15, lon: 17.11 },
  { name: "Braunschweig", lat: 52.27, lon: 10.52 },
  { name: "Bremen", lat: 53.08, lon: 8.81 },
  { name: "Brighton", lat: 50.82, lon: -0.14 },
  { name: "Bristol", lat: 51.45, lon: -2.59 },
  { name: "Brussels", also: ["Bruxelles", "Brussel"], lat: 50.85, lon: 4.35 },
  { name: "Bucharest", also: ["București"], lat: 44.43, lon: 26.1 },
  { name: "Budapest", lat: 47.5, lon: 19.04 },
  { name: "Cambridge", lat: 52.21, lon: 0.12 },
  { name: "Cardiff", lat: 51.48, lon: -3.18 },
  { name: "Chemnitz", lat: 50.83, lon: 12.92 },
  { name: "Chicago", lat: 41.88, lon: -87.63 },
  { name: "Cologne", also: ["Köln"], lat: 50.94, lon: 6.96 },
  { name: "Copenhagen", also: ["København"], lat: 55.68, lon: 12.57 },
  { name: "Dortmund", lat: 51.51, lon: 7.47 },
  { name: "Dresden", lat: 51.05, lon: 13.74 },
  { name: "Dublin", lat: 53.35, lon: -6.26 },
  { name: "Duisburg", lat: 51.43, lon: 6.76 },
  { name: "Düsseldorf", lat: 51.23, lon: 6.78 },
  { name: "Edinburgh", lat: 55.95, lon: -3.19 },
  { name: "Essen", lat: 51.46, lon: 7.01 },
  { name: "Frankfurt", also: ["Frankfurt am Main"], lat: 50.11, lon: 8.68 },
  { name: "Freiburg", also: ["Freiburg im Breisgau"], lat: 48, lon: 7.85 },
  { name: "Geneva", also: ["Genève", "Genf"], lat: 46.2, lon: 6.14 },
  { name: "Glasgow", lat: 55.86, lon: -4.25 },
  { name: "Graz", lat: 47.07, lon: 15.44 },
  { name: "Hamburg", lat: 53.55, lon: 10 },
  { name: "Hanover", also: ["Hannover"], lat: 52.37, lon: 9.74 },
  { name: "Heidelberg", lat: 49.41, lon: 8.69 },
  { name: "Helsinki", lat: 60.17, lon: 24.94 },
  { name: "Karlsruhe", lat: 49.01, lon: 8.4 },
  { name: "Kassel", lat: 51.32, lon: 9.5 },
  { name: "Kiel", lat: 54.32, lon: 10.14 },
  { name: "Leeds", lat: 53.8, lon: -1.55 },
  { name: "Leicester", lat: 52.64, lon: -1.13 },
  { name: "Leipzig", lat: 51.34, lon: 12.37 },
  { name: "Lisbon", also: ["Lisboa"], lat: 38.72, lon: -9.14 },
  { name: "Liverpool", lat: 53.41, lon: -2.98 },
  { name: "Ljubljana", lat: 46.05, lon: 14.51 },
  { name: "London", lat: 51.51, lon: -0.13 },
  { name: "Los Angeles", lat: 34.05, lon: -118.24 },
  { name: "Lübeck", lat: 53.87, lon: 10.69 },
  { name: "Luxembourg", also: ["Luxemburg"], lat: 49.61, lon: 6.13 },
  { name: "Lyon", lat: 45.76, lon: 4.84 },
  { name: "Madrid", lat: 40.42, lon: -3.7 },
  { name: "Magdeburg", lat: 52.13, lon: 11.63 },
  { name: "Mainz", lat: 50, lon: 8.27 },
  { name: "Manchester", lat: 53.48, lon: -2.24 },
  { name: "Mannheim", lat: 49.49, lon: 8.47 },
  { name: "Melbourne", lat: -37.81, lon: 144.96 },
  { name: "Milan", also: ["Milano"], lat: 45.46, lon: 9.19 },
  { name: "Munich", also: ["München"], lat: 48.14, lon: 11.58 },
  { name: "Münster", lat: 51.96, lon: 7.63 },
  { name: "New York", also: ["New York City"], lat: 40.71, lon: -74.01 },
  { name: "Newcastle", also: ["Newcastle upon Tyne"], lat: 54.98, lon: -1.61 },
  { name: "Nottingham", lat: 52.95, lon: -1.15 },
  { name: "Nuremberg", also: ["Nürnberg"], lat: 49.45, lon: 11.08 },
  { name: "Oslo", lat: 59.91, lon: 10.75 },
  { name: "Oxford", lat: 51.75, lon: -1.26 },
  { name: "Paris", lat: 48.86, lon: 2.35 },
  { name: "Potsdam", lat: 52.4, lon: 13.06 },
  { name: "Prague", also: ["Praha"], lat: 50.08, lon: 14.43 },
  { name: "Reykjavik", also: ["Reykjavík"], lat: 64.15, lon: -21.94 },
  { name: "Riga", lat: 56.95, lon: 24.11 },
  { name: "Rome", also: ["Roma"], lat: 41.9, lon: 12.5 },
  { name: "Rostock", lat: 54.09, lon: 12.13 },
  { name: "Rotterdam", lat: 51.92, lon: 4.48 },
  { name: "Salzburg", lat: 47.8, lon: 13.04 },
  { name: "San Francisco", lat: 37.77, lon: -122.42 },
  { name: "Sheffield", lat: 53.38, lon: -1.47 },
  { name: "Singapore", lat: 1.29, lon: 103.85 },
  { name: "Sofia", lat: 42.7, lon: 23.32 },
  { name: "Southampton", lat: 50.9, lon: -1.4 },
  { name: "Stockholm", lat: 59.33, lon: 18.07 },
  { name: "Stuttgart", lat: 48.78, lon: 9.18 },
  { name: "Sydney", lat: -33.87, lon: 151.21 },
  { name: "Tallinn", lat: 59.44, lon: 24.75 },
  { name: "Tokyo", lat: 35.68, lon: 139.69 },
  { name: "Toronto", lat: 43.65, lon: -79.38 },
  { name: "Vienna", also: ["Wien"], lat: 48.21, lon: 16.37 },
  { name: "Vilnius", lat: 54.69, lon: 25.28 },
  { name: "Warsaw", also: ["Warszawa"], lat: 52.23, lon: 21.01 },
  { name: "Wiesbaden", lat: 50.08, lon: 8.24 },
  { name: "Wuppertal", lat: 51.26, lon: 7.18 },
  { name: "Zagreb", lat: 45.81, lon: 15.98 },
  { name: "Zurich", also: ["Zürich"], lat: 47.37, lon: 8.54 },
];

export interface Place extends LatLon {
  /** How to name it back to the person: the city, or the coordinates as understood. */
  readonly label: string;
}

/** Base letters only, so "koln" and "KÖLN" are both Köln. */
const letters = new Intl.Collator("en", { sensitivity: "base" });

export const placeLabel = ({ lat, lon }: LatLon): string => `${lat}, ${lon}`;

export const PLACE_NOT_KNOWN = "We do not know that place. Pick a city from the list or type coordinates, for example 50.94, 6.96.";

/** The place a person typed: a listed city, or "50.94, 6.96". null when it is neither. */
export function placeFrom(text: string): Place | null {
  const typed = text.trim();
  const city = CITIES.find((c) => [c.name, ...(c.also ?? [])].some((name) => letters.compare(name, typed) === 0));
  if (city) return { label: city.name, lat: city.lat, lon: city.lon };

  const parts = typed.split(",").map((part) => part.trim());
  const [lat, lon] = parts.map(Number);
  if (parts.length !== 2 || parts.includes("") || lat === undefined || lon === undefined) return null;
  return isLatitude(lat) && isLongitude(lon) ? { label: placeLabel({ lat, lon }), lat, lon } : null;
}
