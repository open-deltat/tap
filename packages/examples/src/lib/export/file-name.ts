/** Shared with the browser, which names what it saves itself. */
export const exportFileName = (at: number): string => `deltat-${new Date(at).toISOString().slice(0, 10)}.zip`;
