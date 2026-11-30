// SPDX-License-Identifier: AGPL-3.0-or-later
// Based on Abyssal Claims — © 2026 Michal Mazurowski — https://something-rare.com
// ROW-DEPTH-MIN-MAX: when one of the pair is negative and the other is not, the text names a missing or extra minus sign. Invented values.
import { describe, expect, it } from 'vitest';
import { runChecks } from '../../src/core/checks/run';
import { buildDatasets } from '../../src/core/dataset';
import { renderPlain } from '../../src/core/report';
import { proposeLayout, proposeMappings } from '../../src/core/recognize/layout';
import type { Finding, ParsedFile } from '../../src/core/types';
import { textFile } from '../helpers/files';

const check = (file: ParsedFile): Finding[] => {
  const layout = proposeLayout(file);
  const built = buildDatasets(file, layout, proposeMappings(file, layout), [], 'ds');
  return runChecks({ datasets: built.datasets, records: [], parseFindings: [...file.findings, ...built.findings] }, { today: '2026-10-24' }).findings;
};
const HEAD = 'occurrenceID,eventDate,decimalLatitude,decimalLongitude,scientificName,scientificNameID,occurrenceStatus,basisOfRecord,minimumDepthInMeters,maximumDepthInMeters';
const row = (id: string, mn: string, mx: string): string => `${id},2020-05-01,60.5,5.25,Abra alba,urn:lsid:marinespecies.org:taxname:141433,present,HumanObservation,${mn},${mx}`;
const find = (...rows: string[]): Finding => check(textFile('occ.csv', [HEAD, ...rows].join('\n') + '\n')).filter((f) => f.ruleId === 'ROW-DEPTH-MIN-MAX')[0];

const SIGN = { en: /minus sign/i, pl: /minus/i, de: /Minus/, fr: /moins/i } as const;

describe('ROW-DEPTH-MIN-MAX sign hint', () => {
  it('min 0 and max -4144: the text names a missing or extra minus sign, in four languages, value unchanged', () => {
    const f = find(row('o1', '0', '-4144'));
    expect(f.value).toBe('0 > -4144');
    expect(renderPlain(f, 'en')).toContain('One of the two is negative: a missing or extra minus sign is more likely than a swap.');
    for (const l of ['pl', 'de', 'fr'] as const) expect(renderPlain(f, l)).toMatch(SIGN[l]);
  });
  it('two positive depths swapped: no sign sentence', () => {
    const f = find(row('o1', '50', '10'));
    expect(renderPlain(f, 'en')).not.toMatch(/minus sign/i);
  });
  it('both negative: no sign sentence', () => {
    const f = find(row('o1', '-5', '-10'));
    expect(renderPlain(f, 'en')).not.toMatch(/minus sign/i);
  });
  it('the line plural: one line reads "In line 2", several "In lines"', () => {
    const one = find(row('o1', '5', '10'), row('o2', '50', '10'));
    expect(renderPlain(one, 'en')).toMatch(/^In line 3 /);
    expect(renderPlain(one, 'pl')).toMatch(/^W wierszu 3 /);
    expect(renderPlain(one, 'de')).toMatch(/^In Zeile 3 /);
    expect(renderPlain(one, 'fr')).toMatch(/^À la ligne 3,/);
    const two = find(row('o1', '50', '10'), row('o2', '60', '10'));
    expect(renderPlain(two, 'en')).toMatch(/^In lines 2–3 /);
    expect(renderPlain(two, 'fr')).toMatch(/^Aux lignes /);
  });
});
