// SPDX-License-Identifier: AGPL-3.0-or-later
// Based on Abyssal Claims — © 2026 Michal Mazurowski — https://something-rare.com

import { makeFinding } from '../rules/registryCheck';
import type { DataRow, Finding } from '../types';
import { km, writtenDecimals } from './rows';

/*
 * ROW-SIGN-MIRROR: a few positions of a sheet are the mirror image of many others in the sign of one coordinate, and nothing else of the sheet is near them.
 * A sheet without a station column has no name to group by (ROW-STATION-MOVED does), so the sign hint is found from the positions alone:
 * the minority position P (longitude axis: lat/lon; mirror = lat/-lon) has its mirror within MIRROR_KM of a position Q of the other sign, and no position
 * of P's sign (outside the minority group itself) lies within ISOLATED_KM of P. The limits are this tool's own choices, not published values.
 * It never changes a value.
 */

export const MIRROR_KM = 10;
export const ISOLATED_KM = 300;
/** The minority holds at most one third of the rows of minority and majority together. */
const MINORITY_SHARE = 1 / 3;
const MIN_MAJORITY_ROWS = 2;
/** A "minority" of this many distinct positions is a region of its own, not a stray sign: skipped (and the isolation scan stays cheap). */
const MAX_MINORITY_POSITIONS = 2000;
const SHOWN = 3;
const KM_PER_DEG = 111.195;

type Axis = 'longitude' | 'latitude';

interface P {
  lat: number;
  lon: number;
  latDec: number;
  lonDec: number;
  rows: DataRow[];
}

/** Distinct positions (exact lat/lon) of the rows that have both coordinates. */
function distinctPositions(rows: readonly DataRow[]): P[] {
  const by = new Map<string, P>();
  for (const r of rows) {
    if (r.lat === undefined || r.lon === undefined) continue;
    const key = `${r.lat}\u0000${r.lon}`;
    const hit = by.get(key);
    if (hit) hit.rows.push(r);
    else by.set(key, { lat: r.lat, lon: r.lon, latDec: writtenDecimals(r.lat, r.latDecimals ?? (String(r.lat).split('.')[1] ?? '').length), lonDec: writtenDecimals(r.lon, r.lonDecimals ?? (String(r.lon).split('.')[1] ?? '').length), rows: [r] });
  }
  return [...by.values()];
}

/** A grid of cells of `size` degrees over the positions; `near` lists the positions that may lie within `radiusKm` of a point (a superset: the caller measures). */
class Grid {
  private cells = new Map<string, P[]>();
  constructor(
    positions: readonly P[],
    private size: number,
  ) {
    for (const p of positions) {
      const k = this.key(this.cell(p.lat), this.wrap(this.cell(p.lon)));
      const list = this.cells.get(k);
      if (list) list.push(p);
      else this.cells.set(k, [p]);
    }
  }
  private cell = (v: number): number => Math.floor(v / this.size);
  private wrap = (j: number): number => { const n = Math.floor(360 / this.size); return ((j % n) + n) % n; };
  private key = (i: number, j: number): string => `${i},${j}`;
  /** The positions within `radiusKm` of (lat, lon), by the great-circle distance. `visit` returning true ends the walk early. */
  within(lat: number, lon: number, radiusKm: number, visit: (p: P) => boolean | void): void {
    const dLat = radiusKm / KM_PER_DEG;
    const cosMin = Math.cos((Math.min(89.9, Math.abs(lat) + dLat) * Math.PI) / 180);
    const dLon = Math.min(180, dLat / Math.max(cosMin, 0.01));
    const i0 = this.cell(lat - dLat);
    const i1 = this.cell(lat + dLat);
    const j0 = this.cell(lon - dLon);
    const j1 = this.cell(lon + dLon);
    const seen = new Set<number>();
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const jw = this.wrap(j); // wrap over the antimeridian; each wrapped column once
        const id = i * 100000 + jw;
        if (seen.has(id)) continue;
        seen.add(id);
        const list = this.cells.get(this.key(i, jw));
        if (!list) continue;
        for (const p of list) if (km(lat, lon, p.lat, p.lon) <= radiusKm && visit(p) === true) return;
      }
    }
  }
}

const coordOf = (p: P, axis: Axis): number => (axis === 'longitude' ? p.lon : p.lat);
const mirrorOf = (p: P, axis: Axis): [number, number] => (axis === 'longitude' ? [p.lat, -p.lon] : [-p.lat, p.lon]);
const eligible = (p: P, axis: Axis): boolean => (axis === 'longitude' ? Math.abs(p.lon) >= 1 && Math.abs(p.lon) <= 175 : Math.abs(p.lat) >= 1);

function text(p: P): string {
  const lon = `${Math.abs(p.lon).toFixed(Math.min(p.lonDec, 6))} ${p.lon < 0 ? 'W' : 'E'}`;
  const lat = `${Math.abs(p.lat).toFixed(Math.min(p.latDec, 6))} ${p.lat < 0 ? 'S' : 'N'}`;
  return `${lon}, ${lat}`;
}

const rowsOf = (ps: readonly P[]): number => ps.reduce((n, p) => n + p.rows.length, 0);

function listText(ps: readonly P[]): string {
  const sorted = [...ps].sort((a, b) => b.rows.length - a.rows.length || a.rows[0].line - b.rows[0].line);
  const shown = sorted.slice(0, SHOWN).map((p) => `${text(p)} (${p.rows.length} ${p.rows.length === 1 ? 'row' : 'rows'})`);
  return shown.join('; ') + (sorted.length > SHOWN ? `; …+${sorted.length - SHOWN}` : '');
}

interface Cluster {
  minority: P[];
  majority: Set<P>;
}

/** The minority groups of one axis: candidates (mirror within MIRROR_KM of an opposite-sign position) joined by 3-degree cells, then the share and isolation tests. */
function clustersOf(positions: readonly P[], grid: Grid, axis: Axis): Cluster[] {
  const candidates = new Map<P, Set<P>>();
  for (const p of positions) {
    if (!eligible(p, axis)) continue;
    const [mLat, mLon] = mirrorOf(p, axis);
    const sign = Math.sign(coordOf(p, axis));
    let found: Set<P> | undefined;
    grid.within(mLat, mLon, MIRROR_KM, (q) => {
      if (Math.sign(coordOf(q, axis)) === -sign) (found ??= new Set()).add(q);
    });
    if (found) candidates.set(p, found);
  }
  if (candidates.size === 0) return [];
  // join candidates of the same sign that fall in the same or an adjacent 3-degree cell (union-find): the minority may hold several close positions
  const list = [...candidates.keys()];
  const parent = list.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const cellOf = new Map<string, number>();
  const cs = 3;
  list.forEach((p, i) => {
    const ci = Math.floor(p.lat / cs);
    const cj = Math.floor(p.lon / cs);
    const sign = Math.sign(coordOf(p, axis));
    for (let a = -1; a <= 1; a++) {
      for (let b = -1; b <= 1; b++) {
        const hit = cellOf.get(`${sign}|${ci + a}|${cj + b}`);
        if (hit !== undefined) parent[find(i)] = find(hit);
      }
    }
    cellOf.set(`${sign}|${ci}|${cj}`, i);
  });
  const groups = new Map<number, P[]>();
  list.forEach((p, i) => {
    const g = groups.get(find(i));
    if (g) g.push(p);
    else groups.set(find(i), [p]);
  });
  const out: Cluster[] = [];
  for (const members of groups.values()) {
    if (members.length > MAX_MINORITY_POSITIONS) continue;
    const majority = new Set<P>();
    for (const m of members) for (const q of candidates.get(m)!) majority.add(q);
    const minRows = rowsOf(members);
    const majRows = rowsOf([...majority]);
    if (majRows < MIN_MAJORITY_ROWS || minRows > MINORITY_SHARE * (minRows + majRows)) continue;
    const inGroup = new Set(members);
    let isolated = true;
    for (const m of members) {
      const sign = Math.sign(coordOf(m, axis));
      grid.within(m.lat, m.lon, ISOLATED_KM, (q) => {
        if (!inGroup.has(q) && Math.sign(coordOf(q, axis)) === sign) {
          isolated = false;
          return true;
        }
      });
      if (!isolated) break;
    }
    if (isolated) out.push({ minority: members, majority });
  }
  return out;
}

/**
 * ROW-SIGN-MIRROR for the rows of one sheet. `existing` are the findings already made for the sheet: lines that ROW-STATION-MOVED already explains by a sign
 * on this axis (its signLon / signLat) are not said again.
 */
export function checkSignMirror(file: string, sheet: string, rows: readonly DataRow[], existing: readonly Finding[] = []): Finding[] {
  const positions = distinctPositions(rows);
  if (positions.length < 2) return [];
  const grid = new Grid(positions, 1);
  const out: Finding[] = [];
  for (const axis of ['longitude', 'latitude'] as const) {
    const said = new Set<number>();
    for (const f of existing) {
      if (f.ruleId === 'ROW-STATION-MOVED' && f.params[axis === 'longitude' ? 'signLon' : 'signLat'] !== undefined && f.sheet === sheet) for (const l of f.lines ?? []) said.add(l);
    }
    const clusters = clustersOf(positions, grid, axis).filter((c) => !c.minority.every((p) => p.rows.every((r) => said.has(r.line))));
    if (clusters.length === 0) continue;
    const minority = clusters.flatMap((c) => c.minority);
    const majority = [...new Set(clusters.flatMap((c) => [...c.majority]))];
    out.push(
      makeFinding('ROW-SIGN-MIRROR', {
        file,
        sheet,
        lines: minority.flatMap((p) => p.rows.map((r) => r.line)),
        params: {
          axis,
          [axis === 'longitude' ? 'axisLon' : 'axisLat']: 'yes',
          count: rowsOf(minority),
          minority: listText(minority),
          majorityCount: rowsOf(majority),
          majority: listText(majority),
        },
      }),
    );
  }
  return out;
}
