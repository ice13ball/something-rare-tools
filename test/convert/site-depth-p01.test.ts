// SPDX-License-Identifier: AGPL-3.0-or-later
// Based on Abyssal Claims — © 2026 Michal Mazurowski — https://something-rare.com
// The NERC P01 code MBANZZZZ (sea-floor depth below the sea surface) named in a header is the water depth of the site. Invented data.
import { describe, expect, it } from 'vitest';
import { isSiteDepthName } from '../../src/core/convert/seafloor';
import { proposeConvertColumns } from '../../src/core/convert/recognize';
import { rawSheet } from '../helpers/files';

const CTX = { decimalComma: false, date1904: false };
const H = ['Station', 'Date', 'Latitude', 'Longitude'];

describe('MBANZZZZ in a header', () => {
  it('only the declared code SDN:P01::MBANZZZZ is the site depth; a bare word is not', () => {
    expect(isSiteDepthName('SDN:P01::MBANZZZZ')).toBe(true);
    expect(isSiteDepthName('SDN:P01::MBANZZZZ ')).toBe(true);
    expect(isSiteDepthName('MBANZZZZ')).toBe(false);
    expect(isSiteDepthName('SDN:P01::MBANZZZY')).toBe(false);
  });
  for (const header of ['SDN:P01::MBANZZZZ', 'SDN:P01::MBANZZZZ [m]']) {
    it(`"${header}" is proposed as the depth of the site, like "Bot. Depth", and not as a measured variable`, () => {
      const rows = [['S1', '2020-05-01', 54.1, 18.2, 120], ['S2', '2020-05-02', 54.3, 18.4, 85]];
      const mine = proposeConvertColumns(rawSheet([...H, header], rows, 'S'), CTX).find((p) => p.header === header)!;
      const ref = proposeConvertColumns(rawSheet([...H, 'Bot. Depth [m]'], rows, 'S'), CTX).find((p) => p.header === 'Bot. Depth [m]')!;
      expect(mine.role.kind).not.toBe('variable');
      expect(mine.role.kind).toBe(ref.role.kind);
      expect(mine.role).toMatchObject({ kind: 'depth', positive: 'down' });
    });
  }
});
