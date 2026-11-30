// SPDX-License-Identifier: AGPL-3.0-or-later
// Based on Abyssal Claims — © 2026 Michal Mazurowski — https://something-rare.com
// Follow-ups of the long-eMoF reading. All values are invented.
import { describe, expect, it } from 'vitest';
import { convert } from '../../src/core/convert/build';
import type { ConvertSheetInput } from '../../src/core/convert/build';
import { proposeConvertMapping, suggestConvertShape } from '../../src/core/convert/recognize';
import { xlsxFile } from '../helpers/files';
import type { Cell } from './helpers';

function run(sheets: Record<string, Cell[][]>) {
  const f = xlsxFile('book.xlsx', sheets as never);
  const inputs: ConvertSheetInput[] = f.sheets.map((s) => {
    const mapping = proposeConvertMapping(s, { decimalComma: false, date1904: false });
    return { file: { ...f, sheets: [s] }, sheet: s.name, mapping, shape: suggestConvertShape(mapping.columns) ?? 'long' };
  });
  return convert({ sheets: inputs });
}

describe('F1: a flat row with a measurement and no occurrence', () => {
  const H: Cell[] = ['eventID', 'eventDate', 'decimalLatitude', 'decimalLongitude', 'occurrenceID', 'scientificName', 'individualCount', 'measurementType', 'measurementValue', 'measurementUnit'];
  it('is explained by the ledger, never unexplained', () => {
    const r = run({ flat: [H, ['E1', '2022-03-01', 60.1, 4.2, 'o-1', 'Gadus morhua', 3, 'body length', 310, 'mm'], ['E1', '2022-03-01', 60.1, 4.2, 'o-2', null, 2, 'body length', 280, 'mm']] });
    const l = r.ledger.find((x) => x.sheet === 'flat')!;
    expect(l.lines).toMatchObject([{ line: 3, fate: 'no-taxon' }]);
    expect(l.rows.skipped).toEqual([{ reason: 'no-taxon', count: 1 }]);
    expect(r.measurements.filter((m) => m.measurementType === 'body length')).toHaveLength(1);
    expect(l.rows.unexplained).toBe(0);
  });
});

const OCC: Cell[][] = [
  ['eventID', 'occurrenceID', 'scientificName', 'individualCount', 'eventDate', 'decimalLatitude', 'decimalLongitude'],
  ['E1', 'E1-o1', 'Gadus morhua', 3, '2022-03-01', 60.1, 4.2],
  ['E2', 'E2-o1', 'Gadus morhua', 2, '2022-03-02', 60.3, 4.4],
];
const EH: Cell[] = ['eventID', 'occurrenceID', 'measurementType', 'measurementValue'];

describe('item 4: an eMoF row whose eventID is not the event of its occurrence', () => {
  it('still attaches to the named occurrence and says so in a warning with the lines', () => {
    const r = run({ occurrence: OCC, emof: [EH, ['E1', 'E1-o1', 'body length', 5], ['E2', 'E1-o1', 'body length', 6], ['E1', 'E2-o1', 'body length', 7]] });
    const m = r.measurements.filter((x) => x.measurementType === 'body length');
    expect(m.map((x) => x.target.id)).toEqual(['E1-o1', 'E1-o1', 'E2-o1']);
    const f = r.findings.find((x) => x.ruleId === 'CONV-EMOF-EVENT-DIFFERS')!;
    expect(f).toBeDefined();
    expect(f.lines).toEqual([3, 4]);
    expect(f.sheet).toBe('emof');
    expect(r.blocking.map((x) => x.ruleId)).not.toContain('CONV-EMOF-EVENT-DIFFERS');
  });
  it('says nothing when the events agree or the row names no event', () => {
    const r = run({ occurrence: OCC, emof: [EH, ['E1', 'E1-o1', 'body length', 5], [null, 'E2-o1', 'body length', 6]] });
    expect(r.findings.map((x) => x.ruleId)).not.toContain('CONV-EMOF-EVENT-DIFFERS');
  });
});

describe('item 5: a measurementValue shaped like a number that is not one', () => {
  const FLAT: Cell[][] = [
    ['eventID', 'eventDate', 'decimalLatitude', 'decimalLongitude', 'occurrenceID', 'scientificName', 'individualCount', 'measurementType', 'measurementValue'],
    ['E1', '2022-03-01', 60.1, 4.2, 'o-1', 'Gadus morhua', 3, 'body length', '1,25'],
    ['E1', '2022-03-01', 60.1, 4.2, 'o-2', 'Gadus morhua', 3, 'body length', 'present'],
  ];
  it('writes the text as given and names the lines and values (eMoF sheet)', () => {
    const r = run({ occurrence: OCC, emof: [EH, ['E1', 'E1-o1', 'body length', '1,25'], ['E1', 'E1-o1', 'body length', '1.234,5'], ['E2', 'E2-o1', 'body length', '<0,5'], ['E2', 'E2-o1', 'colour', 'present'], ['E2', 'E2-o1', 'body length', 4.5]] });
    expect(r.measurements.filter((x) => x.measurementType === 'body length').map((x) => x.measurementValue)).toEqual(['1,25', '1.234,5', '<0,5', '4.5']);
    const f = r.findings.find((x) => x.ruleId === 'CONV-EMOF-VALUE-NOT-NUMBER')!;
    expect(f.lines).toEqual([2, 3, 4]);
    expect(f.value).toBe('1,25, 1.234,5, <0,5');
    expect(r.blocking.map((x) => x.ruleId)).not.toContain('CONV-EMOF-VALUE-NOT-NUMBER');
  });
  it('is not raised for words or numbers', () => {
    const r = run({ occurrence: OCC, emof: [EH, ['E1', 'E1-o1', 'colour', 'present'], ['E1', 'E1-o1', 'body length', 3.5]] });
    expect(r.findings.map((x) => x.ruleId)).not.toContain('CONV-EMOF-VALUE-NOT-NUMBER');
  });
  it('also on a flat sheet', () => {
    const r = run({ flat: FLAT });
    expect(r.findings.find((x) => x.ruleId === 'CONV-EMOF-VALUE-NOT-NUMBER')?.lines).toEqual([2]);
  });
});
