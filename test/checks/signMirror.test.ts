// SPDX-License-Identifier: AGPL-3.0-or-later
// Based on Abyssal Claims — © 2026 Michal Mazurowski — https://something-rare.com
// ROW-SIGN-MIRROR: a few positions are the mirror image of many in the sign of one coordinate, with no station name. Every value is invented.
import { describe, expect, it } from 'vitest';
import { checkStationRows } from '../../src/core/checks/rows';
import { checkSignMirror } from '../../src/core/checks/signMirror';
import { judge, policyOf } from '../../src/core/convert/policy';
import { exportSheet } from '../convert/exportHelpers';
import type { DataRow } from '../../src/core/types';

let line = 2;
const mk = (lat: number, lon: number, station?: string): DataRow => ({ file: 'a.csv', sheet: 'S', line: line++, station, lat, lon, latDecimals: 3, lonDecimals: 3, values: {} });
const many = (n: number, lat: number, lon: number, jitter = 0.001): DataRow[] => Array.from({ length: n }, (_, i) => mk(lat + (i % 3) * jitter, lon + (i % 5) * jitter));
const run = (rows: DataRow[]) => checkSignMirror('a.csv', 'S', rows);

describe('ROW-SIGN-MIRROR', () => {
  it('fires on the shape of the missed case: 11 rows at +120 against 36 at -120, lines = the 11', () => {
    line = 2;
    const major = many(36, 19.47, -120.025);
    const minor = many(11, 19.47, 120.003);
    const f = run([...major, ...minor]);
    expect(f).toHaveLength(1);
    expect(f[0].ruleId).toBe('ROW-SIGN-MIRROR');
    expect(f[0].params.axis).toBe('longitude');
    expect(f[0].params.count).toBe(11);
    expect(f[0].params.majorityCount).toBe(36);
    expect(f[0].lines).toEqual(minor.map((r) => r.line));
    expect(String(f[0].params.minority)).toContain('E');
    expect(String(f[0].params.majority)).toContain('W');
  });
  it('is silent for groups of equal size and for a majority of one row', () => {
    line = 2;
    expect(run([...many(10, 19.47, -120.025), ...many(10, 19.47, 120.025)])).toEqual([]);
    expect(run([mk(19.47, -120.025), mk(19.47, 120.025)])).toEqual([]);
  });
  it('is silent for a regular global grid (isolation)', () => {
    line = 2;
    const rows: DataRow[] = [];
    for (let lon = -40; lon <= -20; lon++) rows.push(mk(10, lon));
    for (let lon = 20; lon <= 40; lon++) rows.push(mk(10, lon));
    expect(run(rows)).toEqual([]);
  });
  it('is silent near the prime meridian and near the antimeridian', () => {
    line = 2;
    expect(run([...many(20, 10, -0.5), ...many(3, 10, 0.5)])).toEqual([]);
    expect(run([...many(20, 10, -179.9), ...many(3, 10, 179.9)])).toEqual([]);
  });
  it('fires on the latitude axis', () => {
    line = 2;
    const f = run([...many(20, -34.5, 18.4), ...many(3, 34.5, 18.4)]);
    expect(f).toHaveLength(1);
    expect(f[0].params.axis).toBe('latitude');
    expect(f[0].params.count).toBe(3);
  });
  it('does not say twice what ROW-STATION-MOVED says with a sign hint', () => {
    line = 2;
    const rows = [...many(20, 64.6, -50.96).map((r) => ({ ...r, station: 'S1' })), ...many(3, 64.6, 50.96).map((r) => ({ ...r, station: 'S1' }))];
    const own = checkStationRows('a.csv', 'S', rows);
    expect(own.find((f) => f.ruleId === 'ROW-STATION-MOVED')?.params.signLon).toBe('yes');
    expect(checkSignMirror('a.csv', 'S', rows)).toHaveLength(1); // alone it would fire on these rows
    expect(checkSignMirror('a.csv', 'S', rows, own)).toEqual([]);
  });
  it('stays fast on 50,000 distinct positions', () => {
    line = 2;
    const rows: DataRow[] = [];
    for (let i = 0; i < 50000; i++) rows.push(mk(-60 + (i % 250) * 0.48, -170 + Math.floor(i / 250) * 1.7 + (i % 7) * 0.01));
    const t = Date.now();
    run(rows);
    expect(Date.now() - t).toBeLessThan(5000);
  });
  it('/convert: the finding appears for the sheet and asks for acceptance', async () => {
    const H = ['Sample', 'Date', 'Latitude', 'Longitude', 'Species', 'Count'];
    const r = (i: number, lon: number): (string | number)[] => [`s${i}`, '2020-06-01', 19.47 + (i % 3) * 0.001, lon + (i % 5) * 0.001, 'Calanus finmarchicus', 3];
    const rows = [...Array.from({ length: 12 }, (_, i) => r(i, -120.025)), ...Array.from({ length: 4 }, (_, i) => r(100 + i, 120.003))];
    const e = await exportSheet(H, rows, { quantity: { kind: 'count' as const } });
    const f = e.findings.filter((x) => x.ruleId === 'ROW-SIGN-MIRROR');
    expect(f).toHaveLength(1);
    expect(f[0].lines).toHaveLength(4);
    expect(policyOf(f[0])).toBe('accept');
    expect(judge(e.findings).acceptRules).toContain('ROW-SIGN-MIRROR');
  });
});
