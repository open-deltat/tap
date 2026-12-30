/**
 * The same date format in any time zone, made once for each. Making one costs far more than using it,
 * and one search writes hundreds of times.
 */
export function perZone(locale: string, options: Intl.DateTimeFormatOptions): (timeZone: string) => Intl.DateTimeFormat {
  const made = new Map<string, Intl.DateTimeFormat>();
  return (timeZone) => {
    // "europe/BERLIN" is a zone too. By its small letters, so nobody can fill the memory with spellings.
    const zone = timeZone.toLowerCase();
    const format = made.get(zone) ?? new Intl.DateTimeFormat(locale, { ...options, timeZone });
    made.set(zone, format);
    return format;
  };
}
