/**
 * Where an `@handle` ends, as a pattern's source: no letter, digit, accent, - or @ goes on after it, or `@João` would
 * reach whoever is `@jo`. Only Latin letters count as going on: Japanese, Chinese and Korean write the next word right
 * after a name (`@devさん`). Ranges, not `\p{…}`, so a pattern needs no `u` flag.
 */
export const HANDLE_END = "(?![\\w@\\-\\u00c0-\\u00d6\\u00d8-\\u00f6\\u00f8-\\u024f\\u0300-\\u036f\\u1e00-\\u1eff])";
