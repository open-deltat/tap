// The analytics script records each page's address and the one before it. A search address says where
// somebody is looking, often where they are, and the address of /claim ends in the code that gives a
// calendar away. So of these two only the page is recorded and nothing more.

export const ANALYTICS_FILTER = "withoutSearchedPlace";

/** Runs in the browser before the analytics script, which calls it with everything it is about to send. */
export const ANALYTICS_FILTER_SCRIPT = `window.${ANALYTICS_FILTER} = function (type, payload) {
  function plain(address) {
    if (!address) return address;
    var page = new URL(address, location.origin).pathname;
    return page === "/search" || page === "/claim" ? address.split("#")[0].split("?")[0] : address;
  }
  return Object.assign({}, payload, { url: plain(payload.url), referrer: plain(payload.referrer) });
};`;
