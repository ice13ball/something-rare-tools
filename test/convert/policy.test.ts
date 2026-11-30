// SPDX-License-Identifier: AGPL-3.0-or-later
// Based on Abyssal Claims — © 2026 Michal Mazurowski — https://something-rare.com
// The export policy matrix (plan 3.4): what blocks, what the user accepts, what is only shown.
import { describe, expect, it } from 'vitest';
import { exportAllowed, judge, policyOf, rulesWithPolicy } from '../../src/core/convert/policy';
import { validateDataset } from '../../src/core/convert/validate';
import { CONVERT_RULE_DEFS, getConvertRule } from '../../src/core/rules/convert';
import { RULES } from '../../src/core/rules/registry';
import type { Finding, Severity } from '../../src/core/types';
import { exportSheet, META } from './exportHelpers';
import { W1_HEADER, W1_QUANTITY, W1_ROWS } from './helpers';
import { toDataset } from '../../src/core/convert/model';

const f = (ruleId: string, severity: Severity = 'warning'): Finding => ({ ruleId, severity, params: {} });

// The ids the plan's lists named at 668ae00, kept as expected values: the policy now lives in each rule's `exportPolicy`.
const BLOCK_OUTPUT: readonly string[] = ['DWC-TERM-MISSING', 'DWC-TERM-EMPTY', 'DWC-EVENTID-DUPLICATE', 'DWC-PARENT-DANGLING', 'DWC-PARENT-LOOP', 'DWC-OCCURRENCEID-DUPLICATE', 'DWC-VOCAB-VALUE', 'ROW-ZERO-COORD', 'ROW-LAT-RANGE', 'ROW-LON-RANGE', 'ROW-DEPTH-MIN-MAX', 'ROW-DATE-UNPARSEABLE', 'ROW-TIME-OTHER-DAY', 'ROW-NO-COORD'];
const BLOCK_INPUT: readonly string[] = ['IN-LAYOUT-UNSUPPORTED', 'IN-FILE-UNREADABLE', 'ROW-RAGGED'];
const BLOCK_CONV: readonly string[] = ['CONV-COLUMN-UNNAMED', 'CONV-LONG-UNSUPPORTED', 'CONV-SHEET-TRANSPOSED', 'CONV-SHEET-UNITS-ROW', 'CONV-PRESENCE-VALUE', 'CONV-REPLICATE-MISSING', 'CONV-LONG-DUPLICATE', 'CONV-LONG-NO-PARAMETER', 'CONV-TURN-HEADER-BLANK', 'CONV-TURN-HEADER-REPEATED', 'CONV-TURN-NAME-BLANK', 'CONV-TURN-NAME-REPEATED', 'CONV-QUANTITY-UNDECLARED', 'CONV-COUNT-NOT-INTEGER', 'CONV-COVER-RANGE', 'CONV-CLASS-VALUE', 'CONV-NEGATIVE-QUANTITY', 'CONV-SAMPLE-CODE-MISSING', 'CONV-KEY-TOO-LONG', 'CONV-PROFILE-NO-STATION', 'CONV-PROFILE-LEVEL-INCOMPLETE', 'CONV-POSITION-NONE', 'CONV-POSITION-DECLARED-INVALID', 'CONV-DATE-DECLARED-INVALID', 'CONV-EVENT-DATE-MISSING', 'CONV-ID-DUPLICATE', 'CONV-QUANTITY-REPEATED', 'CONV-ROW-COPIES', 'CONV-TAB-IN-VALUE', 'CONV-EMOF-ORPHAN', 'CONV-EMOF-EVENT-MISMATCH', 'CONV-EMOF-VALUE-EMPTY', 'CONV-EMOF-TYPE-EMPTY', 'CONV-BASIS-UNSET', 'CONV-LICENCE-UNSET', 'CONV-EML-MISSING', 'CONV-SPLIT-UNDECIDED', 'CONV-MESH-INVALID', 'CONV-WORMS-UNDECIDED', 'CONV-NO-OCCURRENCES', 'CONV-PROFILE-NOTHING-READ', 'CONV-SEAFLOOR-UNIT', 'CONV-SEAFLOOR-VALUE', 'CONV-ROW-NOT-UNDERSTOOD', 'CONV-JOIN-CONFLICT', 'CONV-JOIN-UNIT-DIFFERS', 'CONV-JOIN-COLUMNS-DIFFER', 'CONV-JOIN-NO-DESCRIPTION', 'CONV-JOIN-NO-MATCH', 'CONV-JOIN-AMBIGUOUS', 'CONV-JOIN-KEY-BLANK', 'CONV-JOIN-KEY-ROLE-LOST', 'CONV-DATE-ORDER-UNDECLARED', 'CONV-DATE-ORDER-CONTRADICTED'].sort();
const ACCEPT: readonly string[] = ['IN-HEADER-SHORT', 'ROW-NON-NUMERIC', 'ROW-LAT-EQ-LON-ISOLATED', 'ROW-INVISIBLE-CHAR', 'ROW-DATE-FUTURE', 'ROW-DEPTH-RANGE', 'ROW-DEPTH-MIXED-SIGN', 'ROW-HEMISPHERE-CONFLICT', 'ROW-HEMISPHERE-MISSING', 'ROW-HEMISPHERE-UNPAIRED', 'DWC-RECOMMENDED', 'CONV-TAXON-SAME-EVENT', 'CONV-WORMS-NO-MATCH', 'CONV-WORMS-NOT-MARINE', 'CONV-NERC-UNKNOWN', 'CONV-NERC-UNIT-MISMATCH', 'CONV-NERC-CODE-MALFORMED', 'CONV-UNIT-NO-P06', 'CONV-COLUMN-NOT-EXPORTED', 'CONV-COLUMN-NUMBER-IGNORED', 'CONV-BIOMASS-KIND-UNSET', 'CONV-SUMMARY-ROW-KEPT', 'CONV-ID-REVISIT', 'CONV-NAMEID-MISSING', 'CONV-NAMEID-APHIA-LIKE', 'CONV-NAMEID-INCOMPLETE', 'CONV-NAMEID-CONFLICT', 'CONV-DEVICE-MISSING', 'CONV-POSITION-DECLARED', 'CONV-DATE-DECLARED', 'CONV-DATE-DECLARED-HELD', 'CONV-PROFILE-STATION-UNMATCHED', 'CONV-PROFILE-STATION-FAR', 'CONV-PROFILE-PRESSURE-NO-UNIT', 'CONV-LICENCE-DIFFERS', 'CONV-NO-SAMPLING-DESCRIPTOR', 'CONV-SEAFLOOR-NO-SITE-DEPTH', 'CONV-DEPTH-CONVERTED', 'CONV-QUANTITY-BLANK-KEPT', 'CONV-ZERO-WITH-BIOMASS', 'CONV-SAMPLE-PER-ROW', 'CONV-BIOMASS-UNIT-UNCLEAR', 'CONV-QUANTITY-REPEATED-ONCE', 'CONV-QUANTITY-SAME-IN-SAMPLE', 'CONV-ROW-COPIES-DROPPED', 'CONV-ROW-COPIES-KEPT', 'CONV-OWN-RECORDS', 'CONV-ROW-COPIES-SPECIMENS', 'CONV-KEY-PART-BLANK', 'CONV-KEY-MIXED-NUMBERS', 'CONV-ROLE-UNCONFIRMED', 'CONV-TAXON-EMPTY-ROW', 'CONV-TIME-SOME-DATES', 'CONV-JOIN-DESCRIPTION-ONLY', 'ROW-STATION-MOVED', 'ROW-STATION-SPREAD-FAR', 'ROW-SIGN-MIRROR', 'CONV-ZERO-SKIPPED', 'CONV-COLUMN-IGNORED-PROPOSED', 'CONV-COLUMN-YEAR-IGNORED', 'CONV-TAXON-ATTRIBUTE-IGNORED', 'CONV-LONG-FLAG-COLUMNS', 'CONV-LONG-FLAG-PARAMETERS', 'CONV-SEAFLOOR-SIGNS', 'CONV-LONG-KEY-VARIES', 'IN-DECIMAL-COMMA', 'IN-ENCODING-FALLBACK', 'ROW-DATE-YYMMDD', 'ROW-LONG-PARAMETER-MERGED', 'ROW-DEPTH-SIGN', 'ROW-LONG-KEY-EXTENDED', 'ROW-LONG-VALUE-SKIPPED', 'CONV-ASIS-EMOF-ROWS-NOT-WRITTEN', 'CONV-ASIS-COLUMNS-OTHER-LEVEL', 'CONV-DWC-TERM-VOCAB', 'CONV-DWC-TERM-TWICE', 'CONV-EMOF-EVENT-DIFFERS', 'CONV-EMOF-VALUE-NOT-NUMBER'];
const SHOW_PREFIXES: readonly string[] = ['CHEM-', 'ROW-SHIP-SPEED', 'ROW-ON-LAND', 'XF-', 'META-', 'LIC-'];

describe('the export policy of the rules, by field', () => {
  it('blocking: every id of the three old block lists', () => {
    expect(rulesWithPolicy('block')).toEqual(expect.arrayContaining([...BLOCK_OUTPUT, ...BLOCK_INPUT, ...BLOCK_CONV]));
  });
  it('to accept, per rule and per run: exactly the old accept list', () => {
    expect(new Set(rulesWithPolicy('accept'))).toEqual(new Set(ACCEPT));
  });
  it('shown only: every rule with an old show-only prefix', () => {
    for (const r of RULES) if (SHOW_PREFIXES.some((x) => r.id.startsWith(x))) expect(r.exportPolicy, r.id).toBe('show');
  });
  it('the three policies partition the registry, and every rule states one', () => {
    const all = [...rulesWithPolicy('block'), ...rulesWithPolicy('accept'), ...rulesWithPolicy('show')];
    expect(all.length).toBe(RULES.length);
    expect(new Set(all).size).toBe(RULES.length);
    for (const r of RULES) expect(['block', 'accept', 'show'], r.id).toContain(r.exportPolicy);
  });
});

describe('the sample-sheet join rules', () => {
  it('place each CONV-JOIN rule as the plan says', () => {
    const p = (id: string) => policyOf(f(id, getConvertRule(id).severity));
    expect(p('CONV-JOIN-DESCRIPTION-ONLY')).toBe('accept');
    for (const id of ['CONV-JOIN-PROPOSED', 'CONV-JOIN-DESCRIPTION-LONG', 'CONV-JOIN-CONFLICT-CHOSEN', 'CONV-JOIN-RESULTS-ONLY', 'CONV-JOIN-FILLED']) expect(p(id), id).toBe('show');
    for (const id of ['CONV-JOIN-CONFLICT', 'CONV-JOIN-UNIT-DIFFERS', 'CONV-JOIN-COLUMNS-DIFFER', 'CONV-JOIN-NO-DESCRIPTION', 'CONV-JOIN-NO-MATCH', 'CONV-JOIN-AMBIGUOUS', 'CONV-JOIN-KEY-BLANK']) expect(p(id), id).toBe('block');
  });
});

describe('the matrix over every rule of /check and of the converter', () => {
  const all = [...RULES, ...CONVERT_RULE_DEFS];
  const policyOfRule = (id: string, sev: Severity) => policyOf(f(id, sev));

  it('the policy of a rule is its field, whatever severity it is raised with (a warning that blocks, an error that is only accepted, ...)', () => {
    for (const r of RULES) for (const s of ['error', 'warning', 'info'] as const) expect(policyOfRule(r.id, s), `${r.id} ${s}`).toBe(r.exportPolicy);
  });

  it('an id no registry knows is by severity: error blocks, anything else is shown', () => {
    expect(policyOfRule('X-UNKNOWN', 'error')).toBe('block');
    expect(policyOfRule('X-UNKNOWN', 'warning')).toBe('show');
    expect(policyOfRule('CHEM-NOT-A-RULE', 'info')).toBe('show');
  });

  it('the matrix, printed as the plan has it', () => {
    const rows = all.map((r) => `${r.id} ${r.severity} -> ${policyOfRule(r.id, r.severity)}`);
    expect(rows.filter((x) => x.endsWith('block')).length).toBeGreaterThan(30);
    expect(rows).toContain('ROW-DATE-UNPARSEABLE warning -> block');
    expect(rows).toContain('ROW-NON-NUMERIC warning -> accept');
    expect(rows).toContain('ROW-SHIP-SPEED warning -> show');
    expect(rows.filter((x) => x.startsWith('META-')).every((x) => x.endsWith('show'))).toBe(true);
    expect(rows).toContain('CONV-ZERO-SKIPPED info -> accept');
    expect(rows).toContain('CONV-COLUMN-NOT-EXPORTED warning -> accept');
    expect(rows).toContain('CONV-NAMEID-MISSING warning -> accept');
    expect(rows).toContain('CONV-DEVICE-MISSING warning -> accept');
  });
});

describe('judge and the export gate', () => {
  it('splits by policy; one acceptance per rule however many findings it has', () => {
    const j = judge([f('ROW-NON-NUMERIC'), f('ROW-NON-NUMERIC'), f('DWC-RECOMMENDED'), f('CONV-ID-DUPLICATE', 'error'), f('CHEM-RANGE'), f('ROW-DATE-UNPARSEABLE')]);
    expect(j.blocking.map((x) => x.ruleId)).toEqual(['CONV-ID-DUPLICATE', 'ROW-DATE-UNPARSEABLE']);
    expect(j.acceptRules).toEqual(['ROW-NON-NUMERIC', 'DWC-RECOMMENDED']);
    expect(j.showOnly.map((x) => x.ruleId)).toEqual(['CHEM-RANGE']);
  });
  it('is open only when nothing blocks and every rule to accept is accepted', () => {
    const fs = [f('ROW-NON-NUMERIC'), f('CHEM-RANGE')];
    expect(exportAllowed(fs, [])).toBe(false);
    expect(exportAllowed(fs, ['ROW-NON-NUMERIC'])).toBe(true);
    expect(exportAllowed([...fs, f('DWC-TERM-EMPTY', 'error')], ['ROW-NON-NUMERIC', 'DWC-TERM-EMPTY'])).toBe(false);
    expect(exportAllowed([], [])).toBe(true);
  });
});

describe('on real conversions', () => {
  it('W1 blocks on nothing and needs two acceptances: no scientificNameID (it replaces the DwC-RECOMMENDED finding) and no sampling device', async () => {
    const e = await exportSheet(W1_HEADER, W1_ROWS, { quantity: W1_QUANTITY, fullList: true });
    const j = judge(e.findings);
    expect(j.blocking).toEqual([]);
    expect([...j.acceptRules].sort()).toEqual(['CONV-DEVICE-MISSING', 'CONV-NAMEID-MISSING']);
    expect(e.findings.some((f) => f.ruleId === 'DWC-RECOMMENDED')).toBe(false);
  });

  it('a sheet with no position or date is blocked (CONV-POSITION-NONE); the description and the choices block by their own rules', async () => {
    const e = await exportSheet(['Sample', 'Abra alba'], [['A1', 4]], { quantity: { kind: 'count' }, meta: { title: '', abstract: '', creators: '', contactEmail: 'nope', institutionCode: '', licence: '', basisOfRecord: '' } });
    const ids = judge(e.findings).blocking.map((x) => x.ruleId);
    expect(ids).toEqual(expect.arrayContaining(['CONV-POSITION-NONE', 'CONV-EML-MISSING', 'CONV-LICENCE-UNSET', 'CONV-BASIS-UNSET']));
    expect(e.files).toEqual([]);
    // the position is said once, in the sheet's terms (CONV-POSITION-NONE); the Event table's empty decimalLatitude / decimalLongitude column is not repeated
    expect(e.findings.filter((x) => x.ruleId === 'DWC-TERM-EMPTY' && (x.field === 'decimalLatitude' || x.field === 'decimalLongitude'))).toEqual([]);
    const missing = e.findings.find((x) => x.ruleId === 'CONV-EML-MISSING')!;
    expect(String(missing.params.fields).split(', ')).toEqual(['title', 'abstract', 'creator', 'contact email', 'institution code', 'dataset name']);
    // basisOfRecord unset is reported once, not also as an empty column
    expect(e.findings.filter((x) => x.ruleId === 'DWC-TERM-EMPTY' && x.field === 'basisOfRecord')).toEqual([]);
  });

  it('eMoF cross-table checks: orphan event, orphan occurrence, mismatch, empty value, empty type', async () => {
    const e = await exportSheet(W1_HEADER, W1_ROWS, { quantity: W1_QUANTITY, fullList: true });
    const ds = e.dataset;
    const m = ds.measurements;
    const bad = {
      ...ds,
      measurements: [
        { ...m[0], eventId: 'NOPE' },
        { ...m[1], occurrenceId: 'NOPE' },
        { ...m[1], eventId: 'S2-a' },
        { ...m[2], value: ' ' },
        { ...m[2], type: '' },
      ],
    };
    const ids = validateDataset(bad, [], { today: '2026-10-25' }).map((x) => x.ruleId);
    for (const id of ['CONV-EMOF-ORPHAN', 'CONV-EMOF-EVENT-MISMATCH', 'CONV-EMOF-VALUE-EMPTY', 'CONV-EMOF-TYPE-EMPTY']) expect(ids, id).toContain(id);
    expect(ids.filter((x) => x === 'CONV-EMOF-ORPHAN')).toHaveLength(2);
    const done = toDataset({ events: [], occurrences: [], measurements: [], methodSteps: [] }, META, { fullList: false, prefixStation: false, worms: false, nvs: false });
    expect(validateDataset(done).map((x) => x.ruleId)).toEqual([]);
  });
});
