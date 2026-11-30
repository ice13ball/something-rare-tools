// SPDX-License-Identifier: AGPL-3.0-or-later
// Based on Abyssal Claims — © 2026 Michal Mazurowski — https://something-rare.com
// The as-is path writes a time-only formatted column as the time, not as a date of 1899. All values are invented.
import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { inflateRawSync } from 'node:zlib';
import { openZip } from '../../src/core/parse/zip';
import { createDirectConvertEngine } from '../../src/worker/convert.handler';
import { EMPTY_METADATA } from '../../src/core/convert/metadata';
import type { DwcAsIsBody } from '../../src/worker/convert.protocol';

const num = (v: number, z: string) => ({ t: 'n' as const, v, z });
const book = (): Uint8Array => {
  const wb = XLSX.utils.book_new();
  const event = [
    ['eventID', 'eventDate', 'eventTime', 'decimalLatitude', 'decimalLongitude'],
    ['E1', num(44682, 'yyyy-mm-dd'), num(0.4375, 'hh:mm'), 55.1, 10.2],
    ['E2', num(44683, 'yyyy-mm-dd'), num(0.75, 'hh:mm'), 55.2, 10.3],
  ];
  const occ = [['occurrenceID', 'eventID', 'scientificName', 'basisOfRecord', 'occurrenceStatus'], ['o1', 'E1', 'Mytilus edulis', 'HumanObservation', 'present']];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(event), 'Event');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(occ), 'Occurrence');
  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx', cellDates: false }));
};
const body = (): DwcAsIsBody => ({ metadata: { ...EMPTY_METADATA, title: 'Invented', abstract: 'An invented test set.', creators: 'Ada Test', contactName: 'Ada Test', contactEmail: 'ada@example.org', institutionCode: 'TST', licence: 'CC-BY-4.0' }, accepted: ['DWC-RECOMMENDED'], generated: '2026-11-26T00:00:00Z' });

describe('as-is: a time-only column', () => {
  it('is written as the time, and a date-only column stays a date', async () => {
    const e = createDirectConvertEngine();
    await e.parse([{ name: 'd.xlsx', bytes: book(), source: 'dropped' }]);
    const out = await e.dwcExport(body());
    const zip = openZip(out.bytes);
    const txt = new TextDecoder().decode(await zip.read(zip.find('event.txt')!, async (d) => new Uint8Array(inflateRawSync(d))));
    const [head, ...rows] = txt.split('\n').filter((l) => l !== '');
    const h = head!.split('\t');
    const r1 = rows[0]!.split('\t');
    expect(r1[h.indexOf('eventTime')]).toBe('10:30');
    expect(rows[1]!.split('\t')[h.indexOf('eventTime')]).toBe('18:00');
    expect(r1[h.indexOf('eventDate')]).toBe('2022-05-01');
  });
});
