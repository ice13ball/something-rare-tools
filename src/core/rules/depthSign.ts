// SPDX-License-Identifier: AGPL-3.0-or-later
// Based on Abyssal Claims — © 2026 Michal Mazurowski — https://something-rare.com
/** ROW-DEPTH-MIN-MAX, one depth of the pair is negative and the other is 0 or positive: a missing or extra minus sign is likelier than a swap. */
export const DEPTH_SIGN_HINT = {
  param: 'signHint',
  plain: {
    pl: `Jedna z dwóch wartości jest ujemna: brakujący lub zbędny minus jest bardziej prawdopodobny niż zamiana miejscami.`,
    en: `One of the two is negative: a missing or extra minus sign is more likely than a swap.`,
    de: `Einer der beiden Werte ist negativ: ein fehlendes oder überzähliges Minuszeichen ist wahrscheinlicher als eine Vertauschung.`,
    fr: `L'une des deux valeurs est négative : un signe moins manquant ou en trop est plus probable qu'une inversion.`,
  },
} as const;
