"use client";

import dynamic from "next/dynamic";

// The browser's half of every example, each in its own file for the browser: a page brings the code of
// the example on it and not of all twelve. Only an import() from client code is split like that.

export const Airline = dynamic(() => import("./airline"));
export const Theater = dynamic(() => import("./theater"));
export const Cinema = dynamic(() => import("./cinema"));
export const Stadium = dynamic(() => import("./stadium"));
export const Hotel = dynamic(() => import("./hotel"));
export const Restaurant = dynamic(() => import("./restaurant"));
export const Parking = dynamic(() => import("./parking"));
export const Availability = dynamic(() => import("./availability"));
export const Meet = dynamic(() => import("./meet"));
export const Live = dynamic(() => import("./live"));
export const Gym = dynamic(() => import("./gym"));
export const Builder = dynamic(() => import("./builder"));
