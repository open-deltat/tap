/** The page a link opens. The code is behind the #, which a browser sends to no server and in no referrer. */
export const CLAIM_PAGE = "/claim";

export const claimLink = (origin: string, code: string): string => `${origin}${CLAIM_PAGE}#${code}`;
