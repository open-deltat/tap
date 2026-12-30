import { bookingDetails } from "./booking-details-live";
import { dtPublic } from "./deltat";
import { createExamples, type Examples } from "./example-service";
import { meetings } from "./meetings";
import { myCalendars } from "./my-calendars-live";
import { publicRegistry } from "./public-registry";

// Everything it needs is one per process already, and so is the queue that keeps two presses apart.
export const examples: Examples = createExamples({ dt: dtPublic, registry: publicRegistry, details: bookingDetails, calendars: myCalendars, meetings });
