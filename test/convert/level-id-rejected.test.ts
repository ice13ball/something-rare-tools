// SPDX-License-Identifier: AGPL-3.0-or-later
// Based on Abyssal Claims — © 2026 Michal Mazurowski — https://something-rare.com
// A cell the converter refuses (a sediment depth written in exponent notation) must not lend its text to a level ID. Invented data.
import { describe, expect, it } from 'vitest';
import { convert } from '../../src/core/convert/build';
import { readConvertFile } from '../../src/core/convert/read';
import { parseFile } from '../../src/core/parse';
import { createDirectConvertEngine } from '../../src/worker/convert.handler';

const CSV = [
  'Site_ID,Date,Latitude,Longitude,Site_depth_m,Type_of_water,Depth_cm,Cl_mg_l',
  'ZP1,2020-05-01,70.1,20.2,45,porewater,0.5,10100.2',
  'ZP1,2020-05-01,70.1,20.2,45,porewater,1e1,10200.3',
  'ZP1,2020-05-01,70.1,20.2,45,porewater,2.5,10300.4',
].join('\n');

describe('level IDs of a profile sheet', () => {
  it('a sediment depth refused for its exponent notation gives no level ID (no ID from the parsed number)', async () => {
    const name = 'inv-porewater.csv';
    const data = new TextEncoder().encode(CSV);
    const parsed = await createDirectConvertEngine().parse([{ name, bytes: data }] as never);
    const f = parsed.files[0];
    const mapping = f.mappings[0];
    const r = convert({ sheets: [{ file: readConvertFile(parseFile(name, data)), sheet: mapping.sheet, mapping, shape: f.suggestedShapes[mapping.sheet] ?? 'wide', profile: { depthIds: true } }] });
    expect(r.findings.some((x) => x.ruleId === 'CONV-SEAFLOOR-VALUE')).toBe(true);
    const ids = r.events.filter((e) => e.eventType === 'profile level').map((e) => e.id);
    expect(ids).toEqual(['ZP1:0.5cmbsf', 'ZP1:2.5cmbsf']);
  });
});
