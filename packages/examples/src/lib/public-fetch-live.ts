import { createPublicFetch } from "./public-fetch";

/** The real network. In a file of its own so that a test of whole servers can put its own names in its place. */
export const publicFetch = createPublicFetch();
