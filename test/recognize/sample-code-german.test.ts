// SPDX-License-Identifier: AGPL-3.0-or-later
// Based on Abyssal Claims — © 2026 Michal Mazurowski — https://something-rare.com
// Synthetic headers and values only.
import { describe, expect, it } from 'vitest';
import { proposeColumns } from '../../src/core/recognize/columns';
import { SAMPLE_CODE_NAME } from '../../src/core/recognize/sampleCodeNames';
import { headerKey } from '../../src/core/recognize/vocab';
import { rawSheet } from '../helpers/files';

const CTX = { decimalComma: false, date1904: false };

describe('whole German sample-code headers: one list for /check and /convert', () => {
  for (const h of ['Nr. der Probe', 'Probennummer', 'Proben-Nr.', 'Probe Nr.', 'Proben-ID']) {
    it(`"${h}" is a sampleId on /check and in the shared list`, () => {
      const p = proposeColumns(rawSheet([h, 'Temperatur'], [['P-1', 4.5], ['P-2', 4.6]], 'S'), CTX);
      expect(p[0].role.kind).toBe('sampleId');
      expect(SAMPLE_CODE_NAME.test(headerKey(h))).toBe(true);
    });
  }
  it('no value-based guessing: a longer header that merely contains the words is not matched', () => {
    const p = proposeColumns(rawSheet(['Nr. der Probe Gruppe', 'Temperatur'], [['P-1', 4.5], ['P-2', 4.6]], 'S'), CTX);
    expect(p[0].role.kind).not.toBe('sampleId');
  });
});
