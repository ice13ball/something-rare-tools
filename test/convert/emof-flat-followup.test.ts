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
