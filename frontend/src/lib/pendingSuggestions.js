// The card names the AI suggested for a deck, kept from the moment it answers until a check
// of them succeeds. The check is free and the answer was paid for, so a check that fails or
// never ends is repeated on its own, with no new AI call. Outside the deck page, like
// `paidCalls`, because that page unmounts whenever it is left.
// shortcut: this tab's memory, so a reload loses the names; upgrade only if that is reported.
const kept = new Map(); // deckId → { names, commander, format }

export const keepNames = (deckId, names, commander, format) => kept.set(deckId, { names, commander, format });

/** The kept names, if they were asked for under this commander and format. Otherwise they
 * are dropped: they would be a suggestion for a different deck. */
export function namesFor(deckId, commander, format) {
  const k = kept.get(deckId);
  if (k && k.commander === commander && k.format === format) return k.names;
  kept.delete(deckId);
  return null;
}

export const dropNames = (deckId) => kept.delete(deckId);
