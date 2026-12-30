// The analytics script records each page's address and the one before it. A search address says where
// somebody is looking, often where they are, so it is recorded as /search and nothing more.

export const ANALYTICS_FILTER = "withoutSearchedPlace";

/** Runs in the browser before the analytics script, which calls it with everything it is about to send. */
export const ANALYTICS_FILTER_SCRIPT = `window.${ANALYTICS_FILTER} = function (type, payload) {
  function plain(address) {
    if (!address) return address;
    return new URL(address, location.origin).pathname === "/search" ? address.split("?")[0] : address;
  }
  return Object.assign({}, payload, { url: plain(payload.url), referrer: plain(payload.referrer) });
};`;
