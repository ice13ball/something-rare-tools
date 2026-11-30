// SPDX-License-Identifier: AGPL-3.0-or-later
// Based on Abyssal Claims — © 2026 Michal Mazurowski — https://something-rare.com
import type { RuleSpec } from './spec';

/*
 * The rules of the eMoF reading that say what was written as given (core/convert/emofCheck.ts).
 *
 *   CONV-EMOF-EVENT-DIFFERS    count   lines = eMoF rows whose eventID is not the event of the occurrenceID they name; attached to the occurrence (warning, accept)
 *   CONV-EMOF-VALUE-NOT-NUMBER count   lines = measurementValue cells that look like a number but are not one; value = the first five, written as given (warning, accept)
 */
export const EMOF_CHECK_RULES: readonly RuleSpec[] = [
  {
    id: 'CONV-EMOF-EVENT-DIFFERS',
    category: 'B',
    severity: 'warning',
    exportPolicy: 'accept',
    params: ['count'],
    plain: {
      pl: `{count} {+count:wiersz pomiarów podaje|wiersze pomiarów podają|wierszy pomiarów podaje} zdarzenie inne niż zdarzenie wystąpienia, które wskazuje ({+lineCount:wiersz|wiersze|wierszy} {lines}). Pomiar trafia do wskazanego wystąpienia, bo occurrenceID jest dokładniejszym kluczem; sprawdź, czy kolumna zdarzenia jest dobra.`,
      en: `{count} measurement {+count:row names|rows name} an event other than the event of the occurrence it points to ({+lineCount:line|lines} {lines}). The measurement goes to the named occurrence, because occurrenceID is the more specific key; check that the event column is right.`,
      de: `{count} {+count:Messzeile nennt|Messzeilen nennen} ein anderes Ereignis als das Ereignis des Vorkommens, auf das sie zeigt ({+lineCount:Zeile|Zeilen} {lines}). Die Messung geht an das genannte Vorkommen, weil occurrenceID der genauere Schlüssel ist; prüfen Sie die Ereignisspalte.`,
      fr: `{count} {+count:ligne de mesure indique|lignes de mesure indiquent} un événement autre que celui de l'occurrence visée ({+lineCount:ligne|lignes} {lines}). La mesure va à l'occurrence nommée, car occurrenceID est la clé la plus précise ; vérifiez la colonne de l'événement.`,
    },
    technical: `{file}, {sheet}:{lines}: {count} eMoF row(s) name an occurrenceID and an eventID that is not the event of that occurrence. The measurement is attached to the occurrence (the more specific key). The warning has to be accepted before the export.`,
  },
  {
    id: 'CONV-EMOF-VALUE-NOT-NUMBER',
    category: 'B',
    severity: 'warning',
    exportPolicy: 'accept',
    params: ['count'],
    plain: {
      pl: `{count} {+count:wartość pomiaru wygląda|wartości pomiarów wyglądają|wartości pomiarów wygląda} jak liczba, ale nią nie jest (np. ${'`'}{value}${'`'}, {+lineCount:wiersz|wiersze|wierszy} {lines}). OBIS oczekuje liczby z kropką dziesiętną; wartości zapisuję tak, jak są.`,
      en: `{count} measurement {+count:value looks|values look} like a number but {+count:is|are} not one (e.g. {value}, {+lineCount:line|lines} {lines}). OBIS expects a number with a decimal point; the values are written as given.`,
      de: `{count} {+count:Messwert sieht|Messwerte sehen} wie eine Zahl aus, {+count:ist|sind} aber keine (z. B. {value}, {+lineCount:Zeile|Zeilen} {lines}). OBIS erwartet eine Zahl mit Dezimalpunkt; die Werte werden unverändert geschrieben.`,
      fr: `{count} {+count:valeur de mesure ressemble|valeurs de mesure ressemblent} à un nombre sans en être un (p. ex. {value}, {+lineCount:ligne|lignes} {lines}). OBIS attend un nombre avec un point décimal ; les valeurs sont écrites telles quelles.`,
    },
    technical: `{file}, {sheet}:{lines}: {count} measurementValue cell(s) are number-shaped text the converter does not turn into a number (a decimal comma in text, thousands separators, a leading < or >). First values: {value}. Written as given, nothing is guessed. The warning has to be accepted before the export.`,
  },
];
