// The evening the stadium stands in, once for each theme: after dark under floodlights, and just
// before, with a low sun. Seat colours are the site's own (globals.css): green is free, ink is yours.

/** Everything built that is not a seat, in the order the shader counts them. */
export const MATTERS = ["step", "wall", "steel", "glass", "ribbon", "window", "door", "box", "boxTaken"] as const;
export type Matter = (typeof MATTERS)[number];

export interface Palette {
  /** Light from above and from the ground, the low sun, and the floodlights. */
  sky: string;
  bounce: string;
  sun: string;
  sunPower: number;
  flood: string;
  floodPower: number;
  matter: Record<Matter, { colour: string; glow: number }>;
  seat: { unknown: string; free: string; taken: string; mine: string };
  arrival: string;
  grass: [string, string];
  apron: string;
  line: string;
  plaza: string;
  plazaGlow: string;
  shadow: number;
  membrane: string;
  lamp: string;
  lampSize: number;
}

const NIGHT: Palette = {
  sky: "#4a4d54",
  bounce: "#1c1c1f",
  sun: "#a3adc2",
  sunPower: 0.3,
  flood: "#f7f9ff",
  floodPower: 1.5,
  matter: {
    step: { colour: "#34353a", glow: 0 },
    wall: { colour: "#232428", glow: 0 },
    steel: { colour: "#d6d7da", glow: 0.03 },
    glass: { colour: "#0d1015", glow: 0 },
    ribbon: { colour: "#34d399", glow: 0.42 },
    window: { colour: "#ffbe78", glow: 0.62 },
    door: { colour: "#07080a", glow: 0 },
    box: { colour: "#ffce94", glow: 0.6 },
    boxTaken: { colour: "#4a4238", glow: 0.1 },
  },
  seat: { unknown: "#454952", free: "#12906a", taken: "#7b7e87", mine: "#ffffff" },
  arrival: "#fbbf24",
  grass: ["#3b7d3a", "#4a9148"],
  apron: "#1d4527",
  line: "#f3f7f2",
  plaza: "#141519",
  plazaGlow: "#ffbe78",
  shadow: 0,
  membrane: "#dfe8f8",
  lamp: "#f7fbff",
  lampSize: 1,
};

const DUSK: Palette = {
  sky: "#cfd8e8",
  bounce: "#a39d97",
  sun: "#ffe0b8",
  sunPower: 0.85,
  flood: "#ffffff",
  floodPower: 0.14,
  matter: {
    step: { colour: "#d6d6d9", glow: 0 },
    wall: { colour: "#c4c5ca", glow: 0 },
    steel: { colour: "#fbfbfc", glow: 0.06 },
    glass: { colour: "#6d7683", glow: 0 },
    ribbon: { colour: "#ffffff", glow: 0.1 },
    window: { colour: "#ffe2b8", glow: 0.4 },
    door: { colour: "#4a4d55", glow: 0 },
    box: { colour: "#ffc987", glow: 0.55 },
    boxTaken: { colour: "#8a8378", glow: 0 },
  },
  seat: { unknown: "#b9bcc4", free: "#12a274", taken: "#c3c6cd", mine: "#0a0a0f" },
  arrival: "#d97706",
  grass: ["#6faa58", "#7db966"],
  apron: "#5b9250",
  line: "#ffffff",
  plaza: "#e8e8ec",
  plazaGlow: "#fff1da",
  shadow: 0.26,
  membrane: "#ffffff",
  lamp: "#fffaf0",
  lampSize: 0.5,
};

export const PALETTES = { dark: NIGHT, light: DUSK } as const;
export type Theme = keyof typeof PALETTES;
