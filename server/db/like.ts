/** Muster für LIKE und ILIKE: der Text irgendwo im Wert; %, _ und \ darin gelten wörtlich */
export const containsPattern = (text: string) => `%${text.replace(/[\\%_]/g, (z) => `\\${z}`)}%`;
