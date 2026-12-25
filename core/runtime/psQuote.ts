/**
 * Text inside a PowerShell script.
 *
 * PowerShell ends a '...' string not only at the straight apostrophe but at the curly ones too (U+2018 to U+201B). Doubling only the
 * straight one let "Don’t save" end the string early: the rest of the text was read as a command (found in the Windows Sandbox on
 * 25 December 2026). Doubling any of them inside '...' gives that one character back.
 */
export const PS_APOSTROPHES = /['\u2018\u2019\u201A\u201B]/g;

/** The inside of a '...' string. */
export function psText(value: string): string { return value.replace(PS_APOSTROPHES, '$&$&'); }
/** A whole '...' string. */
export function psQuote(value: string): string { return `'${psText(value)}'`; }
