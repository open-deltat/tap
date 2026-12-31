// The list beside the demos shows what this visitor booked. An example does not know that the list is
// there, and the list does not know which example made a booking, so they meet here.

const CHANGED = "deltat:my-bookings-changed";

export const tellMyBookingsChanged = (): void => {
  window.dispatchEvent(new Event(CHANGED));
};

export function onMyBookingsChanged(then: () => void): () => void {
  window.addEventListener(CHANGED, then);
  return () => window.removeEventListener(CHANGED, then);
}
