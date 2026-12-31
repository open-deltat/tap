"use client";

import { useState } from "react";
import { roundTo } from "@open-deltat/examples/lib/listings";
import { placeLabel } from "@open-deltat/examples/lib/places";

const LOCATION_REFUSED = "Your browser did not share your location. Type a city or coordinates.";

/** Where the person is, once they press for it. The browser works it out, and it is rounded to `decimals` before it goes anywhere. */
export function useLocate(decimals: number, onFound: (near: string) => void) {
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locate = () => {
    if (!("geolocation" in navigator)) return setError(LOCATION_REFUSED);
    setError(null);
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        onFound(placeLabel({ lat: roundTo(coords.latitude, decimals), lon: roundTo(coords.longitude, decimals) }));
        setLocating(false);
      },
      () => {
        setError(LOCATION_REFUSED);
        setLocating(false);
      },
      { timeout: 10_000, maximumAge: 300_000 }
    );
  };
  return { locate, locating, error };
}
