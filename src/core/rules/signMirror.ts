// SPDX-License-Identifier: AGPL-3.0-or-later
// Based on Abyssal Claims — © 2026 Michal Mazurowski — https://something-rare.com
import type { RuleSpec } from './spec';

/** ROW-SIGN-MIRROR (src/core/checks/signMirror.ts): a few positions are the mirror image of many others in the sign of one coordinate, with no station name to group by. */
export const SIGN_MIRROR_RULES: readonly RuleSpec[] = [
  {
    id: 'ROW-SIGN-MIRROR',
    category: 'B',
    severity: 'warning',
    // export (/convert): a coordinate that probably lost or gained a minus is written into every record of the archive; the person accepts once that the sheet is as intended
    exportPolicy: 'accept',
    params: ['axis', 'count', 'minority', 'majorityCount', 'majority'],
    plain: {
      pl: `{count} {+count:wiersz leży|wiersze leżą|wierszy leży} w miejscu {minority}, będącym odbiciem lustrzanym {majorityCount} {+majorityCount:wiersza|wierszy|wierszy} w miejscu {majority}: prawdopodobnie brakuje minusa albo jest zbędny. Sprawdź znak w źródle.`,
      en: `{count} {+count:row lies|rows lie} at {minority}, the mirror image of {majorityCount} rows at {majority}: probably a missing or extra minus sign. Check the sign in the source.`,
      de: `{count} {+count:Zeile liegt|Zeilen liegen} bei {minority}, dem Spiegelbild von {majorityCount} Zeilen bei {majority}: wahrscheinlich fehlt ein Minuszeichen oder es steht eines zu viel. Prüfen Sie das Vorzeichen in der Quelle.`,
      fr: `{count} {+count:ligne se trouve|lignes se trouvent} à {minority}, image miroir de {majorityCount} lignes à {majority} : probablement un signe moins manquant ou en trop. Vérifiez le signe dans la source.`,
    },
    plainIf: [
      {
        param: 'axisLon',
        plain: {
          pl: `Chodzi o znak długości geograficznej (W/E).`,
          en: `It is the sign of the longitude (W/E).`,
          de: `Es geht um das Vorzeichen des Längengrads (W/O).`,
          fr: `Il s'agit du signe de la longitude (O/E).`,
        },
      },
      {
        param: 'axisLat',
        plain: {
          pl: `Chodzi o znak szerokości geograficznej (S/N).`,
          en: `It is the sign of the latitude (S/N).`,
          de: `Es geht um das Vorzeichen des Breitengrads (S/N).`,
          fr: `Il s'agit du signe de la latitude (S/N).`,
        },
      },
    ],
    technical: `{file}:{lines} {axis}: {count} rows at {minority}; their mirror image (the {axis} with the other sign) is within 10 km of {majorityCount} rows at {majority}, and no other position of the sheet with the same sign lies within 300 km of them.`,
  },
];
