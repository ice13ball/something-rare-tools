// SPDX-License-Identifier: AGPL-3.0-or-later
// Based on Abyssal Claims — © 2026 Michal Mazurowski — https://something-rare.com
import { checkStationRows } from '../checks/rows';
import { checkSignMirror } from '../checks/signMirror';
import { columnOrder, dateFormattedAt, isEpochPlaceholder, looksLikeUnreadDate, parseDate } from '../values/dates';
import type { DeclaredOrder, TwoDigitOrder } from '../values/dates';
import { dateOrderRead, onceDateOrder } from './dateOrder';
import { Collector, metaParser, specsOf } from '../dataset';
import type { Meta } from '../dataset';
import type { Spec } from '../dataset';
import { nameKind } from './measured';
import { headerComment, isBlankCell, isStatisticComment, stripTypeSuffix, unitFromHeader } from '../recognize/columns';
import { badHeaderCodes } from '../recognize/headerCodes';
import { convertDepthText, depthUnitFactor, depthUnitOfHeader, isMetreUnit } from '../recognize/depthUnit';
import type { DepthUnitFactor } from '../recognize/depthUnit';
import { headerKey, p01CodeOf } from '../recognize/vocab';
import { valueText } from '../output/csv';
import { makeConvertFinding } from '../rules/convert';
import type { DataRow, Finding, ParsedFile, RawCell, RawRow, RawSheet, SheetMapping } from '../types';
import { parseNumber } from '../values/numbers';
import { pangaeaNamesUsed, taxonColumnNames } from './headers';
import type { TaxonColumnName } from './headers';
import { buildEventTree, eventDateText, greatCircleM, stationEventId } from './events';
import { DECLARED_POSITION_REMARK, declaredDateRemark } from './events';
import { readDeclaredDate } from './declaredDate';
import type { DeclaredDateReason } from './declaredDate';
import type { SampleSite, TreeOptions } from './events';
import type { VisitKey } from './ids';
import { presenceMark } from './presence';
import { ownRecordsEligible } from './ownRecords';
import { roleUnconfirmedParams, unconfirmedRoles } from './roleUnconfirmed';
import { vetoedColumns, vetoedParams } from './vetoedNumbers';
import { transposedSheetReason } from './transposed';
import { firstRowIsUnits } from '../recognize/layout';
import { SUMMARY_LABEL, VISIT_PARTS, scanStatisticRows, visitLevel, visitQualifier, hasTabOrNewline, occurrenceIdLong, occurrenceIdOwnRow, occurrenceIdWide, shownText, stationPrefixedId } from './ids';
import { UNMATCHED_SHOWN } from './model';
import type { ConvertResult, EventRec, MofIntent, OccRec, ProfileSummary, SourceRef } from './model';
import { measurementTypeText, pickLabel, readDecision, unitContradictsConcept, unitPickFor } from './nerc';
import type { NercDecisions, NercPick } from './nerc';
import { biomassKindConcept, biomassUnit, parseTypedCoordinate, parseTypedNumber, resolveQuantity } from './quantity';
import type { QuantityDeclaration, ResolvedQuantity } from './quantity';
import { columnLetters } from './columnLetters';
import { MAX_LINE_RANGES, formatLines } from '../lines';
import { MAX_PAIRS, longColumnsOf, longReasonOf, originalLines, pivotBlockFindings, pivotNoteFindings } from './pivot';
import { isQuantityHeader, proposeConvertMapping } from './recognize';
import { analyseRepeats } from './repeatedTotal';
import { biomassNameUnit, isTaxonAttribute, isTotalHeader, valuesRepeatWithinSample } from './totalColumns';
import type { ConvertShape } from './recognize';
import { COVER_TYPE, DEVICES, P01, P06, PRESSURE, isDecibar } from './vocab';
import { SEDIMENT_CONTEXT, seafloorMetres, seafloorUnitOf } from './seafloor';
import type { SeafloorDirection, SeafloorUnit } from './seafloor';
import { approvedSplit, distinctSplits, splitTaxon } from './taxon';
import type { ApprovedSplits, SplitEntry, TaxonSplit } from './taxon';
import { isWritableName, wormsEntry, wormsLsid } from './worms';
import type { WormsLookup } from './worms';
import { pushAll } from '../util/arrays';
import { EMOF_ROLE_KINDS } from './emofRoles';
import { applyDwcTerms, termColumnIndexes } from './dwcTermColumns';
import { flatMeasurements, isEmofSheet, isFlatSheet, readEmofSheets } from './emofSheet';
import { FateLog, buildSheetLedger, combineDescriptionLedgers, joinLedgers, notReadLedger, settleEventColumns } from './ledger';
import type { LedgerReason, SheetLedger } from './ledger';
import { MAX_FINDING_LINES, decideRows, leaveOutHolds } from './notWritten';
import { MAX_EVENT_ID, keyColumns, keyPrefixOf, keyReader, mixedKeyColumns } from './sampleKey';
import type { SampleKey, SheetKeyReport } from './sampleKey';
import { joinLines } from './sampleJoin';
import { turnFindings, turnedLines } from './turn';
import { applyMissingCodes } from './missingCode';
import type { CodedCell } from './missingCode';
import type { SampleJoinInfo } from './sampleJoin';

/*
 * The converter's core: confirmed sheets in, records and findings out. Pure: no I/O, no clock, no randomness; the same input gives the same output.
 *
 * One call to `convert()` takes every sheet of the upload (so IDs are checked across the whole archive), the user's decisions (the quantity
 * declaration per sheet, the full-species-list flag, the station prefix toggle, the approved taxon splits, the flattened levels) and returns
 * EventRec / OccRec / MofIntent records plus findings. A result with blocking findings still carries what could be built, so the page can show
 * the preview next to the list of what has to be fixed; `ok` says whether the records may go to the writer (stage 2).
 */

/** What the person declared as the one position of a sheet, read: applied, refused (one reason per cause), or not declared. */
type DeclaredPositionRead =
  | { kind: 'none' }
  | { kind: 'invalid'; reasons: { reason: 'latitude' | 'longitude' | 'uncertainty' | 'position-role' | 'position-joined' | 'profile'; value?: string; description?: string }[] }
  | { kind: 'ok'; lat: number; lon: number; latText: string; lonText: string; uncertainty: number; typed: { lat: string; lon: string; uncertainty: string } };

/** The remark written beside every position the person declared (event.txt georeferenceRemarks). */

/**
 * One position declared for a sheet (Q5): only for a sheet whose mapping has no latitude / longitude role at all (a blank column is still a role: a declaration never fills gaps), typed
 * latitude within ±90, longitude within ±180 and an uncertainty above zero. Typed, never inferred; a refusal names each cause once and applies nothing.
 */
function readDeclaredPosition(sin: ConvertSheetInput): DeclaredPositionRead {
  const d = sin.declaredPosition;
  if (d === undefined) return { kind: 'none' };
  // a profile sheet's levels take their positions from their own columns (or the station): a declaration is refused there, not dropped
  if (sin.profile !== undefined) return { kind: 'invalid', reasons: [{ reason: 'profile' }] };
  const join = sin.sampleJoin;
  // a position role on a column the results sheet itself has, or on one the joined description sheet lends: the person looks at the results sheet, so the reason names where the positions are
  const own = sin.mapping.columns.some((c) => (c.role.kind === 'latitude' || c.role.kind === 'longitude') && (join === undefined || c.index < join.results.width));
  if (own) return { kind: 'invalid', reasons: [{ reason: 'position-role' }] };
  if (join !== undefined && sin.mapping.columns.some((c) => (c.role.kind === 'latitude' || c.role.kind === 'longitude') && c.index >= join.results.width)) return { kind: 'invalid', reasons: [{ reason: 'position-joined', description: join.description.sheet.name }] };
  const lat = parseTypedCoordinate(d.lat);
  const lon = parseTypedCoordinate(d.lon);
  const u = parseTypedNumber(d.uncertaintyM);
  const reasons: { reason: 'latitude' | 'longitude' | 'uncertainty'; value: string }[] = [];
  if (!lat.ok || Math.abs(lat.value) > 90) reasons.push({ reason: 'latitude', value: d.lat.trim() });
  if (!lon.ok || Math.abs(lon.value) > 180) reasons.push({ reason: 'longitude', value: d.lon.trim() });
  if (!u.ok) reasons.push({ reason: 'uncertainty', value: d.uncertaintyM.trim() });
  if (reasons.length > 0 || !lat.ok || !lon.ok || !u.ok) return { kind: 'invalid', reasons };
  return { kind: 'ok', lat: lat.value, lon: lon.value, latText: lat.text, lonText: lon.text, uncertainty: u.value, typed: { lat: lat.text, lon: lon.text, uncertainty: u.text } };
}

/**
 * CONV-POSITION-NONE: a sheet that wrote sample events, none of which has a position on itself or on an ancestor, and whose mapping gives no latitude / longitude
 * (or only a position column that is blank in every row). Said in the sheet's terms, so the output table's empty decimalLatitude / decimalLongitude column is not
 * the only message. A profile sheet is not judged here (CONV-PROFILE-LEVEL-INCOMPLETE). A position lent by a confirmed join or declared for the sheet is on the events
 * already, so the chain test covers it.
 */
function positionNoneFindings(sheets: readonly ConvertSheetInput[], events: readonly EventRec[]): Finding[] {
  const byId = new Map(events.map((e) => [e.id, e]));
  const positioned = (e: EventRec): boolean => {
    const seen = new Set<string>();
    for (let x: EventRec | undefined = e; x !== undefined && !seen.has(x.id); x = x.parentId === undefined ? undefined : byId.get(x.parentId)) {
      if (x.lat !== undefined && x.lon !== undefined) return true;
      seen.add(x.id);
    }
    return false;
  };
  const out: Finding[] = [];
  for (const sin of sheets) {
    if (sin.profile !== undefined) continue;
    // a refused declaration is said once, by its own message
    if (readDeclaredPosition(sin).kind === 'invalid') continue;
    const mine = events.filter((e) => e.eventType === 'sample' && e.source !== undefined && e.source.file === sin.file.fileName && e.source.sheet === sin.sheet);
    if (mine.length === 0 || mine.some(positioned)) continue;
    const raw = sin.file.sheets.find((x) => x.name === sin.sheet);
    const lat = sin.mapping.columns.filter((c) => c.role.kind === 'latitude');
    const lon = sin.mapping.columns.filter((c) => c.role.kind === 'longitude');
    const blankCol = (c: { index: number }): boolean => raw !== undefined && raw.rows.every((r) => isBlankCell(r.cells[c.index] ?? null));
    const withData = (cs: typeof lat): boolean => cs.length > 0 && cs.some((c) => !blankCol(c));
    const params: { count: number; column?: string; axis?: string } = { count: mine.length };
    if (lat.length === 0 && lon.length === 0) {
      // no position column at all: the plain text
    } else if (lat.length === 0 || lon.length === 0) {
      // one coordinate only: a position needs both. With data in it, the way out is to mark the other column; blank, the person may drop the role and declare a position
      const one = lat.length > 0 ? lat : lon;
      if (withData(one)) {
        params.column = one[0].header;
        params.axis = 'missing';
      } else params.column = one[0].header;
    } else {
      const blank = [...lat, ...lon].filter(blankCol);
      if (!withData(lat) || !withData(lon)) {
        // a coordinate without a single value; when the other has values, declaring a position is not offered (a position role is still there)
        const bad = blank.length > 0 ? blank[0] : undefined;
        if (bad === undefined) continue;
        params.column = bad.header;
        if (withData(lat) || withData(lon)) params.axis = 'blank';
      } else continue;
    }
    out.push(makeConvertFinding('CONV-POSITION-NONE', { file: sin.file.fileName, sheet: sin.sheet, params }));
  }
  return out;
}

/** A sheet whose sample events have no eventDate (OBIS requires one): what blocks, and which lines a "leave these samples out and list them" would take out. */
export interface UndatedSheet {
  /** Position of the sheet among the sheets handed to `convert()`. */
  inputIndex: number;
  file: string;
  sheet: string;
  /** `no-date-role`: nothing on the sheet is marked as a date. `blank-cells`: a date column exists and the samples' cells are empty. */
  how: 'no-date-role' | 'blank-cells';
  /** Samples named (a sample whose undated lines are all filled but unreadable is no part of it: ROW-DATE-UNPARSEABLE / CONV-DATE-ORDER-UNDECLARED speak for it). */
  samples: number;
  /** The lines of those samples (`blank-cells`: the lines whose date cells are empty), sorted. */
  lines: number[];
  eventIds: string[];
  /** The sheet is the pivot of a long one: its lines are not the file's lines, so no leave-out is offered. */
  pivoted: boolean;
  /** The sheet was turned (its samples are the source columns): a sample is a column, not a line, so no leave-out is offered. */
  turned: boolean;
  /** The sheet is the results sheet of a confirmed join: the advice never says "join the sheet that describes the samples", and the lines of `describedLines` are the description's own. */
  joined?: { file: string; sheet: string };
  /** `blank-cells` where every date cell is a column of the joined description sheet: the blank cells are there, on these lines of the description (`lines` stays the results lines the leave-out takes out). */
  describedLines?: number[];
  /** With a lent date: the samples that have no row in the description sheet at all (accepted as results-only), with their results lines. Said apart from the description's own lines. */
  resultsOnly?: { samples: number; lines: number[] };
  /** No sample of the sheet has a date, a date cell nowhere holds anything, and no date is lent or turned: the person may declare one date for the whole sheet. */
  whole: boolean;
}

/**
 * The sample events that have no eventDate of their own (a sample made of replicates takes the span of its replicates, a station never gives its date to a sample), by sheet. A replicate whose sample
 * is dated is dated by it; a replicate whose sample is not is part of that sample.
 */
function undatedSheets(sheets: readonly ConvertSheetInput[], rawSheets: readonly ConvertSheetInput[], events: readonly EventRec[], samples: ReadonlyMap<string, SampleAcc>): UndatedSheet[] {
  const undated = events.filter((e) => e.eventType === 'sample' && e.eventDate === undefined && e.source !== undefined);
  if (undated.length === 0) return [];
  // the lines of a sample: its own, and those of its replicates
  const linesOf = new Map<string, number[]>();
  for (const a of samples.values()) {
    const owner = a.site.parentSample?.id ?? a.site.id;
    const list = linesOf.get(owner);
    if (list === undefined) linesOf.set(owner, [...a.lines]);
    else list.push(...a.lines);
  }
  const out: UndatedSheet[] = [];
  for (const sin of sheets) {
    if (sin.profile !== undefined) continue;
    const mine = undated.filter((e) => e.source!.file === sin.file.fileName && e.source!.sheet === sin.sheet);
    if (mine.length === 0) continue;
    const specs = specsOf(sin.mapping);
    const dateCells = [specs.when, specs.dateParts?.year, specs.dateParts?.month, specs.dateParts?.day].filter((x) => x !== undefined);
    const how = dateCells.length === 0 ? 'no-date-role' : 'blank-cells';
    const raw = sin.file.sheets.find((x) => x.name === sin.sheet);
    const rowAt = new Map((raw?.rows ?? []).map((r) => [r.line, r]));
    // a date cell with something in it that could not be read is not "no date"
    const filled = (line: number): boolean => dateCells.some((c) => !isBlankCell(rowAt.get(line)?.cells[c.index] ?? null));
    const lines: number[] = [];
    const eventIds: string[] = [];
    const info = sin.sampleJoin;
    // a date lent by the description is blank in the description sheet: the person fills it there, on the description's own lines. A sample with no row there at all (a results-only sample, accepted by the person)
    // has no cell to fill in: it is named on its own, with its results lines
    const lent = info !== undefined && how === 'blank-cells' && dateCells.every((c) => info.columns[c.index]?.side === 'description');
    const described = new Set<number>();
    let describedSamples = 0;
    const bare = { samples: 0, lines: [] as number[] };
    for (const e of mine) {
      const own = linesOf.get(e.id) ?? [];
      const named = how === 'no-date-role' ? own : own.filter((l) => !filled(l));
      if (named.length === 0) continue;
      eventIds.push(e.id);
      lines.push(...named);
      if (!lent) continue;
      const theirs = named.map((l) => info.lentFrom.get(l) ?? info.descriptionOnly.get(l)).filter((l) => l !== undefined);
      if (theirs.length > 0) {
        describedSamples++;
        for (const l of theirs) described.add(l);
      } else {
        bare.samples++;
        bare.lines.push(...named);
      }
    }
    if (eventIds.length === 0) continue;
    // no sample of the sheet has a date and none could come from anywhere else (a date cell holding something, a date lent by the description sheet, a turned date row): the person may declare one for the whole sheet
    const everySample = events.filter((e) => e.eventType === 'sample' && e.source !== undefined && e.source.file === sin.file.fileName && e.source.sheet === sin.sheet).length;
    const anyDateCell = (raw?.rows ?? []).some((r) => dateCells.some((c) => !isBlankCell(r.cells[c.index] ?? null)));
    const whole = eventIds.length === everySample && !anyDateCell && declaredDateRefusal(sin, raw, dateCells) === undefined;
    const sorted = [...new Set(lines)].sort((a, b) => a - b);
    const describedLines = describedSamples > 0 ? [...described].sort((a, b) => a - b) : undefined;
    out.push({
      inputIndex: rawSheets.indexOf(sin),
      file: sin.file.fileName,
      sheet: sin.sheet,
      how,
      samples: eventIds.length,
      pivoted: raw?.pivot !== undefined,
      turned: raw?.turn !== undefined,
      lines: sorted,
      eventIds,
      ...(info === undefined ? {} : { joined: { file: info.description.file.fileName, sheet: info.description.sheet.name } }),
      ...(describedLines === undefined ? {} : { describedLines }),
      whole,
      ...(bare.samples === 0 ? {} : { resultsOnly: { samples: bare.samples, lines: [...new Set(bare.lines)].sort((a, b) => a - b) } }),
    });
  }
  return out;
}

/**
 * Why a sheet cannot take a declared date, from its structure alone (the one predicate the page's offer and the converter's refusal share): a profile sheet, a date (or a part of one) lent by the joined description
 * sheet, a turned sheet whose header gives the dates or that has a date column.
 */
function declaredDateRefusal(sin: ConvertSheetInput, raw: RawSheet | undefined, dateCells: readonly { index: number }[]): 'profile' | 'date-joined' | 'date-turned' | undefined {
  if (sin.profile !== undefined) return 'profile';
  const info = sin.sampleJoin;
  if (info !== undefined && dateCells.some((c) => info.columns[c.index]?.side === 'description')) return 'date-joined';
  if (raw?.turn !== undefined && (raw.turn.headerDates === true || dateCells.length > 0)) return 'date-turned';
  return undefined;
}

/** One date declared for a sheet and applied: said once per sheet, with the number of samples it was written on. */
interface DeclaredDateApplied {
  sin: ConvertSheetInput;
  text: string;
  count: number;
  long: boolean;
}

/**
 * The date or interval the PERSON declared for a sheet on which no sample has a date (round 3, Task 17). Typed, never read from a file name, a sheet name, a header or a value. Applied to every sample of the sheet
 * (with the eventRemarks that says so) only when the text is ISO 8601, in order and not in the future, and the sheet has no date at all: a sample with a date, a date cell holding something unreadable, a date lent by
 * the joined description sheet or a date row of a turned sheet refuses the declaration (it never fills gaps). Refusals are findings; nothing is applied then. Must run before the event tree is built.
 */
function applyDeclaredDates(sheets: readonly ConvertSheetInput[], samples: ReadonlyMap<string, SampleAcc>, today: string | undefined, methodSteps: string[], findings: Finding[]): DeclaredDateApplied[] {
  const applied: DeclaredDateApplied[] = [];
  for (const sin of sheets) {
    if (sin.declaredDate === undefined) continue;
    const base = { file: sin.file.fileName, sheet: sin.sheet, value: sin.declaredDate.trim() };
    // a date read from a companion file that no longer fits the sheet is held back and said, never a block (the person did not type it this time); a typed one, or one that is not a date, is refused
    const refuse = (reason: DeclaredDateReason | 'profile' | 'some-dated' | 'date-joined' | 'date-turned' | 'no-today', extra: Record<string, string> = {}): void => {
      const held = sin.declaredDateFromFile === true && (reason === 'profile' || reason === 'some-dated' || reason === 'date-joined' || reason === 'date-turned');
      findings.push(makeConvertFinding(held ? 'CONV-DATE-DECLARED-HELD' : 'CONV-DATE-DECLARED-INVALID', { ...base, params: { reason, ...extra } }));
    };
    if (today === undefined) {
      refuse('no-today');
      continue;
    }
    const specs = specsOf(sin.mapping);
    const dateCells = [specs.when, specs.dateParts?.year, specs.dateParts?.month, specs.dateParts?.day].filter((x) => x !== undefined);
    const raw = sin.file.sheets.find((x) => x.name === sin.sheet);
    const structural = declaredDateRefusal(sin, raw, dateCells);
    if (structural === 'profile') {
      refuse('profile');
      continue;
    }
    const read = readDeclaredDate(sin.declaredDate, today);
    if (!read.ok) {
      refuse(read.reason);
      continue;
    }
    if (structural !== undefined) {
      refuse(structural, structural === 'date-joined' ? { description: sin.sampleJoin!.description.sheet.name } : {});
      continue;
    }
    const mine = [...samples.values()].filter((a) => a.source.file === sin.file.fileName && a.source.sheet === sin.sheet);
    if (mine.length === 0) continue;
    const anyCell = (raw?.rows ?? []).some((r) => dateCells.some((c) => !isBlankCell(r.cells[c.index] ?? null)));
    if (anyCell || mine.some((a) => a.site.date !== undefined)) {
      refuse('some-dated');
      continue;
    }
    const count = new Set(mine.map((a) => a.site.parentSample?.id ?? a.site.id)).size;
    for (const a of mine) {
      a.site.date = read.date;
      a.site.eventRemarks = declaredDateRemark(count, sin.sheet);
    }
    methodSteps.push(`Sheet ${sin.sheet} of ${sin.file.fileName}: eventDate ${read.text} declared by the person for all ${count} samples; not in the source file`);
    applied.push({ sin, text: read.text, count, long: read.long });
  }
  return applied;
}

export interface ConvertSheetInput {
  file: ParsedFile;
  /** The sheet's name inside `file`. */
  sheet: string;
  /** The confirmed roles of the sheet (types.ts ColumnRole, with the converter's roles). */
  mapping: SheetMapping;
  /** wide: the HEADERS of the taxon columns are taxa; long: a taxon column and a quantity column. */
  shape: ConvertShape;
  /** What the numbers mean (kind, unit, basis, sample size). Missing or incomplete blocks (CONV-QUANTITY-UNDECLARED). */
  quantity?: QuantityDeclaration;
  /** The cruise code when the sheet has no cruise column (it also fills a cruise cell left empty). */
  cruise?: string;
  /** The sampling device of this sheet's samples: a verified one (a DEVICES key) or the user's own text. Absent: CONV-DEVICE-MISSING. */
  device?: SamplingDevice;
  /** The mesh size in micrometres, as typed. Optional. */
  meshUm?: string;
  /**
   * The NERC identifiers the user confirmed for the sheet's measured-variable columns, by column index (stage 5). Absent or unconfirmed: no identifier is written for
   * that column (CONV-NERC-UNKNOWN, CONV-UNIT-NO-P06). Each pick is checked here (src/core/convert/nerc.ts readDecision); nothing else is believed.
   */
  nerc?: NercDecisions;
  /**
   * Stage 6: present = the user marked this sheet "profile / environment of this cruise" (CTD casts, bottle data, environmental stations). Every row of it is then its OWN
   * event under its station (eventType "profile level", min = max depth = the row's depth), and its measured variables and its pressure are eMoF rows of THAT event, never
   * of a sample. `shape`, `quantity`, `device` and `meshUm` mean nothing for such a sheet and are not read.
   */
  profile?: ProfileDeclaration;
  /** Columns whose proposed taxon-header role the page replaced by "ignore" because the candidate is not confirmed; such a column is still the proposal, not a decision of the user (CONV-LONG-UNSUPPORTED). */
  unconfirmedTaxa?: readonly number[];
  /** The columns whose role the person changed in the table (the page records it as it does for a taxon header): never listed by CONV-ROLE-UNCONFIRMED, even when the role they chose is the one proposed. Not a role, not saved anywhere. */
  handSet?: readonly number[];
  /**
   * The columns the person set to ignore (a requested `ignore` where the worker's own proposal was another role; the worker computes it, never the page). A column set to ignore that holds data is
   * named by CONV-COLUMN-IGNORED when it is in this list and by CONV-COLUMN-IGNORED-PROPOSED (accepted once) when it is not. Absent (a core caller, a test): every ignore counts as the converter's proposal.
   */
  ignoreChosen?: readonly number[];
  /**
   * The person's answer for a column (by index on the sheet) whose cells hold -99, -999 or -9999 (ROW-MISSING-CODE): `missing` = leave those cells empty before the sheet is read and list them in the rows not written with the
   * reason `missing-code`; `real` = they are values and are written as they are. A column with a code and no answer blocks the export; an answer for a column with no code is untouched.
   */
  missingCodes?: Readonly<Record<number, 'missing' | 'real'>>;
  /** The indexes among `missingCodes` that a companion file gave (it holds only for the same header and the same number of rows): said in the finding. */
  missingCodesFromFile?: readonly number[];
  /**
   * The person's answer for the rows of this sheet whose station or sample cell is a total word (Total, Suma, Razem, Summe, Gesamt, Somme) or whose label is a statistic in a block (Mean, SD ...):
   * `leave-out` = they are summary rows, left out and listed (reason summary-row); `keep` = they are real stations or samples and are read like any other row. It holds only while `count` equals the number of
   * rows the sheet holds back today (CONV-SUMMARY-ROW-UNDECIDED names them); otherwise the question is asked again. `fromFile` = a companion file gave it (it holds only for the same header and the same number of rows).
   */
  summaryRows?: { answer: 'leave-out' | 'keep'; count: number; fromFile?: boolean };
  /**
   * The person's answer for a TEXT in ONE count (quantity or wide taxon) column, keyed by `countTextKey(column index, the cell's trimmed text as written)` (case kept; `absent` and `Absent` are two texts, and the
   * same text in two columns is two answers): `absence` = the cell is read as the
   * number 0 (absent with the full-list tick, else left out as a zero); `leave-out` = the cell is left out and listed (reason text-cell); `present` = a presence with the text in the remarks. An answer holds only
   * while `count` equals the cells with that text in that column today (CONV-TEXT-IN-TAXON-CELL names them: its `held`); with no answer the cells are held and the export is blocked.
   * No word is read as an absence by itself. `fromFile` = a companion file gave it.
   */
  countTexts?: Readonly<Record<string, { answer: CountTextAnswer; count: number; fromFile?: boolean }>>;
  /**
   * The person's "same answer for every text of this column" (by column index on the sheet): it applies to every text of the column that `countTexts` does not answer. It holds while `count` equals the cells
   * of the column that hold a text today (the `columnTexts` of CONV-TEXT-IN-TAXON-CELL and CONV-COUNT-TEXT-DECIDED name that number per column). Never preselected.
   */
  countTextColumns?: Readonly<Record<number, { answer: CountTextAnswer; count: number; fromFile?: boolean }>>;
  /** Set by convert() itself, never by a caller: the texts whose per-text answer no longer holds (they ask again; a column answer does not take them over). */
  countTextsStale?: readonly string[];
  /** The user's tick "read this sheet as a normal table": a sheet that looks transposed (CONV-SHEET-TRANSPOSED) is read as it stands, row 1 being the header. */
  readAsTable?: boolean;
  /**
   * The user's tick for this sheet: "This is a list of species found (presence only, no counts)". Never automatic. A long sheet with a taxon column and no quantity column writes one
   * occurrence per taxon row, occurrenceStatus present; a wide sheet reads its cells as marks (presence.ts). No organismQuantity is written and no quantity declaration is asked.
   */
  presenceOnly?: boolean;
  /**
   * The person's explicit choice for this sheet: "each row is its own record". Honoured only on a sheet `ownRecordsEligible` accepts (a long sheet with a taxon column and no occurrenceID column; no
   * profile, pivot or turn); anywhere else it is ignored. Every occurrenceID is then the sample's eventID and the line number of the row in the SOURCE file (`occurrenceIdOwnRow`), a row with no
   * quantity column is one individual (unless `presenceOnly`), and the cost is said by CONV-OWN-RECORDS. The page holds the guard on the number of rows; core takes a bare boolean.
   */
  ownRecords?: boolean;
  /** The same choice as a companion file of an earlier run recorded it: said in the finding. */
  ownRecordsFromFile?: boolean;
  /**
   * With `ownRecords`: the answer "keep identical rows as separate records" to CONV-ROW-COPIES. A bare `keepCopies: true` mirrors `dropCopies: true` for tests; the page sends `keepCopiesCount`
   * (the number of copies the answer was given for), honoured only when today's analysis finds exactly that many. Without `ownRecords` both are ignored; `dropCopies` wins over them.
   */
  keepCopies?: boolean;
  keepCopiesCount?: number;
  /** The count above came from a companion file: said in the finding. */
  keepCopiesFromFile?: boolean;
  /**
   * The user's choice for a long sheet whose quantity (or weight) is a per-taxon TOTAL repeated on the rows of its size classes (CONV-QUANTITY-REPEATED): write one occurrence per sample and taxon, with that
   * total taken once. Rows of a group that disagree stay blocked. Never automatic; a sheet without that pattern ignores it.
   */
  totalOnce?: boolean;
  /** The user's choice on CONV-QUANTITY-REPEATED: "these are real counts". Nothing is looked for in the sheet (repeatedTotal.ts). */
  realCounts?: boolean;
  /** The user's choice on CONV-ROW-COPIES: the rows that are exact copies of another row are not converted. */
  dropCopies?: boolean;
  /**
   * The same choice, as a companion file of an earlier run recorded it: with the number of copies it was given for. Honoured only when today's analysis finds exactly that many copies; otherwise
   * the check runs and the question is open (the answer of a file cannot switch a check off for rows it never saw). Ignored when `dropCopies` is true.
   */
  dropCopiesCount?: number;
  /** The count above came from a companion file: said in the finding. */
  dropCopiesFromFile?: boolean;
  totalOnceFromFile?: boolean;
  /**
   * The choice "write one occurrence per sample and taxon", with the number of groups it was given for (the same rule as `dropCopiesCount`). The number is `collapsedGroups` of the analysis
   * (the groups the choice writes once), the same one CONV-QUANTITY-REPEATED-ONCE reports and the companion file keeps.
   */
  totalOnceCount?: number;
  /**
   * The choice "these are real counts", with the number of rows the tick covered (the rows of the groups that repeat the total, `affected`). Honoured only when today's analysis finds the same number of
   * rows; otherwise the checks run and the question is open (a tick must not switch a check off for rows it never saw).
   */
  realCountsRows?: number;
  /** The same answer as a companion file recorded it (the page and the message say where it came from). */
  realCountsRowsFile?: number;
  /**
   * The reasons the user answered "leave these rows out and list them" for (notWritten.ts: only a reason that blocks can be answered). Never prefilled, never a default. A reason given with its count
   * holds only while the sheet has the same number of rows of that reason; a bare reason holds whatever the count (for callers that are not the page).
   */
  leaveOut?: readonly (string | { reason: string; count: number })[];
  /** The same answers as a companion file recorded them: the reason, the lines it affected and the rows of the sheet. Honoured only when both numbers are the same today (the question reopens otherwise). */
  leaveOutFile?: readonly { reason: string; count: number; rows: number }[];
  /**
   * The columns the PERSON picked to say which rows are one sample, for a sheet that has no sample codes (sampleKey.ts). The sample code of a row is made of their values; the guesses about visits
   * and the station prefix are not applied to it. Never guessed, never prefilled; absent = the sheet is read exactly as before.
   */
  sampleKey?: SampleKey;
  /** The key was read from a companion file of an earlier run (the message says so and offers "Ask again"). */
  sampleKeyFromFile?: boolean;
  /**
   * Set only on the merged results input that mergeSampleSheets (sampleJoin.ts) returns, after the person confirmed that another sheet describes this sheet's samples: where every merged column and
   * lent cell came from, and the findings of the merge. Absent = the sheet is read exactly as before.
   */
  sampleJoin?: SampleJoinInfo;
  /**
   * The day/month order the PERSON declared for a date column, by column index (never guessed): for the dates no cell of the column decides (5/4/2023). Absent = such cells block (CONV-DATE-ORDER-UNDECLARED).
   * Every reader of a date in the converter (the date written, the date inside an ID, the date compared in a join) takes the order from the same helper (values/dates.ts columnOrder).
   * A merged (joined) input keeps the results sheet's indexes and the description's entries shifted by the results width.
   */
  dayMonthOrder?: Readonly<Record<number, DeclaredOrder>>;
  /** The columns whose declared order came from the companion file (the message says so). */
  dayMonthOrderFromFile?: readonly number[];
  /**
   * The order the person declared for the NN-NN-NN dates (two-digit year) of a column (index): ymd, dmy or mdy. A second answer, independent of dayMonthOrder (the slash order): each is judged
   * only against its own kind of cell, and a column of both kinds can carry both. Used where the NN-NN-NN cells of the column fit more than one order. Merged inputs shift it like dayMonthOrder.
   */
  yyOrder?: Readonly<Record<number, TwoDigitOrder>>;
  /** The columns whose two-digit order came from the companion file (the message says so). */
  yyOrderFromFile?: readonly number[];
  /**
   * ONE position the PERSON declared for the whole sheet (typed latitude, longitude and uncertainty in metres; never inferred, never prefilled). Applied only to a sheet that has no latitude / longitude
   * role at all, never to fill gaps; every sample then carries it with its uncertainty and a georeferenceRemarks that says it was declared. Refused otherwise (CONV-POSITION-DECLARED-INVALID).
   */
  declaredPosition?: { lat: string; lon: string; uncertaintyM: string };
  /** The declaration above came from a companion file: said in the finding. */
  declaredPositionFromFile?: boolean;
  /**
   * ONE date or interval (ISO 8601: YYYY, YYYY-MM, YYYY-MM-DD or A/B of those) the PERSON typed for every sample of this sheet. Applied only to a sheet on which no sample has a date; the archive says it in
   * eventRemarks and in the methods. Never inferred, never prefilled. Refused otherwise (CONV-DATE-DECLARED-INVALID).
   */
  declaredDate?: string;
  /** The declaration above came from a companion file: said in the finding. */
  declaredDateFromFile?: boolean;
}

export interface ProfileDeclaration {
  /**
   * The user's explicit approval (one tick per sheet) of level IDs made of the station's eventID and the depth AS WRITTEN in the sheet (the pressure as written when the sheet
   * has no depth column), for a sheet that has no code column of its own. Without the tick, and without a code column, the sheet's rows block (CONV-SAMPLE-CODE-MISSING).
   * Never derived from the order of the rows.
   */
  depthIds?: boolean;
  /**
   * The user's explicit tick (one per sheet, never automatic): match the stations of this sheet to the biology stations ignoring a trailing cast number ("-6" of "PS27/006-6"), on both
   * sides. Event labels of PANGAEA carry the cast of each device, so a net cast ("PS27/006-6") and a CTD cast ("PS27/006-1") of one station differ only by that suffix. A base that
   * more than one biology station has is not matched (it is never guessed). The level then sits under the biology station; its own ID keeps the cast, so the casts stay apart.
   */
  ignoreCast?: boolean;
  /**
   * The user's explicit tick (one per sheet, never automatic), for a sheet that has NO station column (a file of lat, lon, time, depth and variables): each distinct position is a
   * station. The station's ID is `<cruise>:<latitude>_<longitude>` with the two numbers as written in the sheet (a decimal comma turned into a point, nothing else). A row with no
   * position then has no station (CONV-PROFILE-NO-STATION). Ignored when the sheet has a station column.
   */
  positionStation?: boolean;
}

export type SamplingDevice = { kind: 'known'; key: keyof typeof DEVICES } | { kind: 'other'; text: string };

export interface ConvertOptions {
  /** "This is a full species list" (one tick per upload, kept only in the companion file): a 0 is an absence. */
  fullList?: boolean;
  /** Prefix a sample's eventID with its station's eventID, for sample codes that repeat between stations. */
  prefixStation?: boolean;
  /** Drop the station and/or cruise level. */
  flatten?: TreeOptions['flatten'];
  /** Today as a UTC calendar day (YYYY-MM-DD), handed in by the caller (the core never reads the clock). Without it a declared date is refused (no-today), never accepted unchecked. Callers: the page (the person's local day) and the worker (UTC day when the page sent none). */
  today?: string;
}

export interface ConvertInput {
  sheets: readonly ConvertSheetInput[];
  options?: ConvertOptions;
  /** The user's decisions on taxon splits: verbatim text -> the split accepted. Absent = undecided (blocks when the split changes the name). */
  approvedSplits?: ApprovedSplits;
  /**
   * What the WoRMS opt-in found, by scientificName (stage 4, core/convert/worms.ts). Absent = no lookup: nothing is written and nothing is raised. A name that
   * already has a scientificNameID from the sheet is never looked up and never overwritten.
   */
  worms?: WormsLookup;
  /** How many answers of an older companion file (no number of rows with them) came with the files: they are not applied, and the person is told once (CONV-COMPANION-OLD). */
  oldCompanionAnswers?: number;
}

/* ---------- reading one sheet ---------- */

export interface Cols {
  sampleId?: Spec;
  taxonHeaders: Spec[];
  taxonCell?: Spec;
  quantity?: Spec;
  quantityType?: Spec;
  lifeStage?: Spec;
  qualifier?: Spec;
  /** The column that numbers the replicates or sub-samples of one sample: each value is an event under the sample. */
  replicate?: Spec;
  taxonId?: Spec & { aphia: boolean };
  occurrenceId?: Spec;
  effort?: Spec & { unit?: string };
  depthMin?: Spec & { positive: 'down' | 'up' | 'unknown'; unit?: string };
  depthMax?: Spec & { positive: 'down' | 'up' | 'unknown'; unit?: string };
  depthPlain?: Spec & { positive: 'down' | 'up' | 'unknown'; unit?: string };
  /** Stage 6: the FIRST pressure column; read only on a profile sheet (a second one is not read, as a second depth is not). */
  pressure?: Spec & { unit?: string };
  /** The FIRST depth-below-seafloor column (sediment / porewater): written as a distance above the surface in metres, negative below (core/convert/seafloor.ts). */
  seafloor?: Spec & { unit?: string; positive: SeafloorDirection };
  /** Measured-variable columns with a name: each becomes one eMoF row per sample event (stage 5). `name` is the variable as the column's role gives it, `unit` as given. */
  /** Biomass / weight columns next to the quantity column of a long sheet: one eMoF row per occurrence and column (as given, never converted). `basis` = the kind of mass, when known. */
  biomass: (Spec & { basis?: 'wet' | 'dry' | 'afdw' })[];
  /** Measured-variable columns whose value belongs to the OCCURRENCE of a long sheet's row (role.perOccurrence): one eMoF row of the occurrence per column, the value and the unit as given. */
  occVars: (Spec & { name: string; unit?: string; p01?: string })[];
  variables: (Spec & { name: string; unit?: string; /** the P01 code the header declares (the role's `p01`), if any */ p01?: string })[];
}

export function colsOf(mapping: SheetMapping, header: readonly string[] | undefined): Cols {
  const c: Cols = { taxonHeaders: [], variables: [], biomass: [], occVars: [] };
  for (const m of mapping.columns) {
    const spec = { index: m.index, header: m.header };
    const r = m.role;
    switch (r.kind) {
      case 'sampleId':
        c.sampleId ??= spec;
        break;
      case 'taxon':
        if (r.header === true) c.taxonHeaders.push(spec);
        else c.taxonCell ??= spec;
        break;
      case 'quantity':
        c.quantity ??= spec;
        break;
      case 'quantityType':
        c.quantityType ??= spec;
        break;
      case 'lifeStage':
        c.lifeStage ??= spec;
        break;
      case 'qualifier':
        c.qualifier ??= spec;
        break;
      case 'replicate':
        c.replicate ??= spec;
        break;
      case 'biomass':
        c.biomass.push({ ...spec, ...(r.basis === undefined ? {} : { basis: r.basis }) });
        break;
      case 'occurrenceId':
        c.occurrenceId ??= spec;
        break;
      case 'taxonId':
        c.taxonId ??= { ...spec, aphia: r.aphia === true };
        break;
      case 'effort':
        c.effort ??= { ...spec, ...(r.unit === undefined ? {} : { unit: r.unit }) };
        break;
      case 'variable': {
        const name = r.variable.trim();
        const unit = r.unit?.trim();
        // the P01 code a header declares is read from the PARSED FILE's own header here (not from the role, nor from the header text the page sent in the mapping): a declared concept is
        // written only for the code the column's own header holds
        const own = header?.[m.index];
        const declared = own === undefined ? undefined : p01CodeOf(stripTypeSuffix(own))?.code;
        if (name !== '' && r.perOccurrence === true) {
          c.occVars.push({ ...spec, name, ...(unit === undefined || unit === '' ? {} : { unit }), ...(declared === undefined ? {} : { p01: declared }) });
          break;
        }
        if (name !== '') c.variables.push({ ...spec, name, ...(unit === undefined || unit === '' ? {} : { unit }), ...(declared === undefined ? {} : { p01: declared }) });
        break;
      }
      case 'depthBelowSeafloor':
        c.seafloor ??= { ...spec, positive: r.positive === 'up' ? 'up' : 'down', ...(r.unit === undefined || r.unit.trim() === '' ? {} : { unit: r.unit.trim() }) };
        break;
      case 'pressure':
        c.pressure ??= { ...spec, ...(r.unit === undefined || r.unit.trim() === '' ? {} : { unit: r.unit.trim() }) };
        break;
      case 'depth': {
        // the unit is read from the header whoever chose the role (a depth picked by hand has a bare role); a unit stated on the role wins
        const stated = r.unit !== undefined && r.unit.trim() !== '' ? r.unit : depthUnitOfHeader(m.header);
        // a converted unit on a header that talks of sediment or a core ('sediment depth km') makes no sense as a water depth: it blocks instead
        const unit = stated !== undefined && depthUnitFactor(stated) !== undefined && SEDIMENT_CONTEXT.test(m.header) ? `${stated} (sediment)` : stated;
        const d = { ...spec, positive: r.positive, ...(unit === undefined ? {} : { unit }) };
        if (r.bound === 'min') c.depthMin ??= d;
        else if (r.bound === 'max') c.depthMax ??= d;
        else c.depthPlain ??= d;
        break;
      }
      default:
        break;
    }
  }
  // two variable columns of one name ('Temp [deg C] (CTD)', 'Temp [deg C] (bottle)') would write the same measurementType twice: the comment of the header (else the header) tells them apart
  // a variable whose comment says it is a spread or a count of the variable ('Temp [deg C] (std dev)') keeps that in its type: it is not the temperature
  for (const group of [c.variables, c.occVars]) {
    for (const v of group) {
      const cm = headerComment(v.header);
      if (cm !== undefined && isStatisticComment(cm) && !v.name.includes(cm)) v.name = `${v.name} (${cm})`;
    }
  }
  for (const group of [c.variables, c.occVars]) {
    const count = new Map<string, number>();
    for (const v of group) count.set(v.name, (count.get(v.name) ?? 0) + 1);
    for (const v of group) {
      if ((count.get(v.name) ?? 0) > 1) v.name = `${v.name} (${headerComment(v.header) ?? v.header.trim()})`;
    }
  }
  return c;
}

/**
 * A column ticked "of each organism" is written on the occurrences of a LONG sheet that has a taxon column. On a wide sheet (or a profile sheet) there is no occurrence per row: the column is
 * written as an ordinary variable of the sample instead of being dropped.
 */
function demoteOccurrenceVars(cols: Cols, sin: ConvertSheetInput): Cols {
  if ((sin.shape === 'long' && sin.profile === undefined && cols.taxonCell !== undefined) || cols.occVars.length === 0) return cols;
  return { ...cols, variables: [...cols.variables, ...cols.occVars], occVars: [] };
}

/**
 * PANGAEA writes its Date/Time column in UTC: "Date/Time of sampling/measurement provided in ISO format (YYYY-MM-DDThh:mm:ss) and in UTC. An additional column with
 * local date/time may be provided" (https://wiki.pangaea.de/wiki/Data_submission, section "Data"; and https://wiki.pangaea.de/wiki/Event: "Date/Time is provided as ISO-format
 * YYYY-MM-DD T hh:mm:ss, UTC", read 2026-10-26). So a time with no zone in the column PANGAEA calls "Date/Time" of a PANGAEA file is UTC. A local-time column has another name and is not this.
 */
export const isUtcBySource = (file: ParsedFile, whenHeader: string | undefined): boolean => file.kind === 'pangaea' && whenHeader !== undefined && /^date\/time$/i.test(whenHeader.replace(/\s*\[[^\]]*\]/g, '').trim());

/** The scientificNameID a taxon ID column gives for a cell text: an AphiaID column (whole numbers only) as the urn:lsid, any other taxon ID column as given. */
function sheetNameId(col: Spec & { aphia: boolean }, idText: string): string | undefined {
  return col.aphia ? (/^[1-9]\d*$/.test(idText) ? `urn:lsid:marinespecies.org:taxname:${idText}` : undefined) : idText;
}

const text = (raw: unknown): string | undefined => {
  if (raw === null || raw === undefined) return undefined;
  const t = String(raw).trim();
  return t === '' ? undefined : t;
};

/**
 * The lines of a sheet that the parser found RAGGED (ROW-RAGGED: more or fewer fields than the header). Such a row is not converted: its values are shifted against the header, so any
 * cell read from it could belong to another column. The finding itself stops the export (policy.ts) and names the lines.
 */
function raggedLines(file: ParsedFile, sheet: string): ReadonlySet<number> {
  return new Set(file.findings.filter((f) => f.ruleId === 'ROW-RAGGED' && f.sheet === sheet).flatMap((f) => f.lines ?? []));
}

/** Lines and an example per (sheet, field): the shape of every "these rows" finding. */
/** The share of the repeated-ID groups a column must tell apart for the hint "use it as the replicate" (and at least two groups when there are several). */
export const REPLICATE_HINT_SHARE = 0.8;

/**
 * Rows that make the same ID, in groups (the lines of one repeated ID each), and a column that the mapping ignores and that tells the rows of MOST groups apart: that column probably numbers
 * replicates or sub-samples of one sample (a frame, a quadrat), and the advice is to give it the role "replicate" instead of "change a code". A group is told apart when every row of it has a
 * filled, different value in the column. The column is offered when it tells apart at least 80 % of the groups and at least two of them (a single group needs it to tell that one apart): a real
 * duplicate left in the source (the same sample, replicate and taxon twice) must not hide the offer for the other 56 groups of 57; the message says how many groups would remain. A column that
 * is a measurement (a unit in its header) or a quantity is expected to differ between replicates and does not count. When two columns tell the same most groups apart, none is offered.
 */
function replicateColumn(sheets: readonly ConvertSheetInput[], file: string, sheetName: string, groups: readonly (readonly number[])[]): { column: string; separated: number; total: number } | undefined {
  const sin = sheets.find((s) => s.file.fileName === file && s.sheet === sheetName);
  const sheet = sin?.file.sheets.find((x) => x.name === sheetName);
  if (sin === undefined || sheet === undefined || sin.profile !== undefined) return undefined;
  const byLine = new Map(sheet.rows.map((r) => [r.line, r] as const));
  const usable = groups.map((g) => g.flatMap((l) => (byLine.get(l) === undefined ? [] : [byLine.get(l)!]))).filter((rows) => rows.length >= 2);
  if (usable.length === 0) return undefined;
  const need = usable.length === 1 ? 1 : Math.max(2, Math.ceil(usable.length * REPLICATE_HINT_SHARE));
  const found: { column: string; separated: number }[] = [];
  for (const c of sin.mapping.columns) {
    // an ignored column, or a numeric one the proposer took for a measured variable without a unit (a numeric Replicate column): for the HINT only, the role itself is the user's to give
    if ((c.role.kind !== 'ignore' && !(c.role.kind === 'variable' && c.role.unit === undefined)) || c.header.trim() === '' || unitFromHeader(c.header).unit !== undefined || isQuantityHeader(c.header)) continue;
    if (isUnnamedColumn(sin, sheet, c.index)) continue;
    let separated = 0;
    for (const rows of usable) {
      const values = rows.map((r) => (isBlankCell(r.cells[c.index] ?? null) ? undefined : String(r.cells[c.index]).trim()));
      if (!values.some((v) => v === undefined) && new Set(values).size === values.length) separated++;
    }
    if (separated >= need) found.push({ column: c.header.trim(), separated });
  }
  if (found.length === 0) return undefined;
  const best = Math.max(...found.map((f) => f.separated));
  const top = found.filter((f) => f.separated === best);
  return top.length === 1 ? { column: top[0].column, separated: best, total: usable.length } : undefined;
}

/** The column indexes of the given specs that exist. */
const indexesOf = (...specs: ({ index: number } | undefined)[]): number[] => specs.flatMap((c) => (c === undefined ? [] : [c.index]));

class Lines {
  private readonly map = new Map<string, { lines: Set<number>; examples: string[]; sheet: string; file: string; field: string }>();
  add(file: string, sheet: string, field: string, line: number, example?: string): void {
    const key = `${file}\u0000${sheet}\u0000${field}`;
    let e = this.map.get(key);
    if (!e) this.map.set(key, (e = { lines: new Set(), examples: [], sheet, file, field }));
    e.lines.add(line);
    if (example !== undefined && e.examples.length < 5 && !e.examples.includes(example)) e.examples.push(example);
  }
  entries(): { file: string; sheet: string; field: string; lines: number[]; examples: string[] }[] {
    return [...this.map.values()].map((e) => ({ file: e.file, sheet: e.sheet, field: e.field, lines: [...e.lines].sort((a, b) => a - b), examples: e.examples }));
  }
  get size(): number {
    return this.map.size;
  }
}

export type CountTextAnswer = 'absence' | 'leave-out' | 'present';

/** The key of a per-text answer: the column index on the sheet and the trimmed text, so an answer never reaches the cells of another column. */
export const countTextKey = (index: number, text: string): string => `${index}\u001f${text}`;

/** What one sheet holds of text cells in its count columns: the cells by `countTextKey` (column and text as written) and by column index. */
export interface CountTextTally {
  readonly texts: Map<string, number>;
  readonly columns: Map<number, number>;
}

/** The sheet's answers kept for what still holds: each answer only where its count is today's count of cells; a per-text answer that does not hold is remembered as stale. */
function countTextsHolding(sin: ConvertSheetInput, tally: CountTextTally | undefined): ConvertSheetInput {
  if (sin.countTexts === undefined && sin.countTextColumns === undefined) return sin;
  const all = Object.entries(sin.countTexts ?? {});
  const texts = all.filter(([text, a]) => tally?.texts.get(text) === a.count);
  const columns = Object.entries(sin.countTextColumns ?? {}).filter(([index, a]) => tally?.columns.get(Number(index)) === a.count);
  const stale = all.filter(([text, a]) => tally?.texts.get(text) !== a.count).map(([text]) => text);
  return { ...sin, countTexts: texts.length === 0 ? undefined : Object.fromEntries(texts), countTextColumns: columns.length === 0 ? undefined : Object.fromEntries(columns), ...(stale.length === 0 ? {} : { countTextsStale: stale }) };
}

/** Whether every answer of the sheet holds (nothing was dropped by `countTextsHolding`). */
const allHold = (before: ConvertSheetInput, after: ConvertSheetInput): boolean => Object.keys(before.countTexts ?? {}).length === Object.keys(after.countTexts ?? {}).length && Object.keys(before.countTextColumns ?? {}).length === Object.keys(after.countTextColumns ?? {}).length;

/** Counts the readings of the sheets one `convert()` makes (a test reads it: a file whose answers all hold is read once). */
export const passCounter = { count: 0 };

/** The `index:count` list of the columns a text is in, for the page (each count = the text cells of that whole column). */
const columnTextsParam = (indexes: Iterable<number>, tally: CountTextTally): string => [...new Set(indexes)].sort((a, b) => a - b).map((i) => `${i}:${tally.columns.get(i) ?? 0}`).join(',');

/** The cells that hold this text in all the listed columns (the number the person's answer is given for: the sum of the per-column counts). */
const heldParam = (indexes: readonly number[], text: string, tally: CountTextTally, fallback: number): number => indexes.reduce((n, i) => n + (tally.texts.get(countTextKey(i, text)) ?? 0), 0) || fallback;

/** The `index:n` list of the cells that hold this text in each listed column: each column's answer is stored with its own count. */
const heldAtParam = (indexes: readonly number[], text: string, tally: CountTextTally): string => [...indexes].sort((a, b) => a - b).map((i) => `${i}:${tally.texts.get(countTextKey(i, text)) ?? 0}`).join(',');

/** The cells of one text in the count columns of a sheet (or of the part of them that has one answer, whatever their column): where they are. One entry per text and answer state, so a text found in 13 columns is ONE question. */
class TextCells {
  private readonly map = new Map<string, { text: string; answer?: CountTextAnswer; fromColumn: boolean; fromFile: boolean; file: string; sheet: string; lines: Set<number>; cells: number; columns: string[]; indexes: number[] }>();
  add(file: string, sheet: string, text: string, line: number, column: string, index: number, given?: { answer: CountTextAnswer; fromColumn: boolean; fromFile: boolean }): void {
    const key = `${file}\u0000${sheet}\u0000${text}\u0000${given?.answer ?? ''}\u0000${given?.fromColumn === true}\u0000${given?.fromFile === true}`;
    let e = this.map.get(key);
    if (e === undefined) this.map.set(key, (e = { text, ...(given === undefined ? {} : { answer: given.answer }), fromColumn: given?.fromColumn === true, fromFile: given?.fromFile === true, file, sheet, lines: new Set(), cells: 0, columns: [], indexes: [] }));
    e.lines.add(line);
    e.cells++;
    if (!e.columns.includes(column)) e.columns.push(column);
    if (!e.indexes.includes(index)) e.indexes.push(index);
  }
  entries(): { text: string; answer?: CountTextAnswer; fromColumn: boolean; fromFile: boolean; file: string; sheet: string; lines: number[]; cells: number; columns: string[]; indexes: number[] }[] {
    return [...this.map.values()].map((e) => ({ ...e, lines: [...e.lines].sort((a, b) => a - b) }));
  }
}

/**
 * The rows a sheet holds back as summary rows (a total word as the whole sample or station cell, or a statistic label of a block) and the person's answer for them. The answer holds only for the number of
 * rows it was given for; with no answer (or one for another number) the rows are held and the export is blocked (CONV-SUMMARY-ROW-UNDECIDED). `keep` makes them ordinary rows.
 */
interface SummaryHold {
  /** line -> the label that holds the row back */
  readonly held: ReadonlyMap<number, string>;
  readonly answer: 'leave-out' | 'keep' | undefined;
  readonly fromFile: boolean;
  /** this line is not read as a sample or a station: held, and not answered `keep` */
  out(line: number): boolean;
}
function summaryHoldOf(sin: ConvertSheetInput, held: ReadonlyMap<number, string>): SummaryHold {
  const given = sin.summaryRows;
  const answer = given !== undefined && held.size > 0 && given.count === held.size ? given.answer : undefined;
  return { held, answer, fromFile: answer !== undefined && given?.fromFile === true, out: (line) => held.has(line) && answer !== 'keep' };
}

/**
 * The one finding of a sheet's held rows: the question until the person answers, then the note of the answer. `count` = the rows this finding names; `held` = all the rows the converted sheet holds back, the number an
 * answer must be given for (a joined sheet's question can be split in two, one for the results and one for the description sheet: both carry the same `held`).
 */
function summaryFindings(lines: ReturnType<Lines['entries']>, hold: SummaryHold): Finding[] {
  return lines.map((e) => {
    const base = { file: e.file, sheet: e.sheet, lines: e.lines, value: e.examples.join(', ') };
    return hold.answer === undefined
      ? makeConvertFinding('CONV-SUMMARY-ROW-UNDECIDED', { ...base, params: { count: e.lines.length, held: hold.held.size } })
      : makeConvertFinding('CONV-SUMMARY-ROW-SKIPPED', { ...base, params: { count: e.lines.length, held: hold.held.size, answer: hold.answer, ...(hold.fromFile ? { fromFile: 'yes' } : {}) } });
  });
}

interface SampleAcc {
  site: SampleSite;
  sheetKey: string;
  shape: ConvertShape;
  lines: number[];
  /** the station text of the first row, to tell a repeated code of another station from a conflict */
  station?: string;
  dateText?: string;
  effortText?: string;
  conflicts: Set<string>;
  source: SourceRef;
  /** the sample's effort MoF was written */
  effortWritten: boolean;
  /** the sampling device and mesh size measurements of this sample were written */
  deviceWritten: boolean;
  /** the measured-variable columns of this sample that were written, by column index, with the text written (a long sheet repeats the sample on every row of it) */
  varValues: Map<number, string>;
}

/** Where a repeated ID stands: every file and sheet it occurs in, with its own lines (a duplicate across files is reported at each place). */
type Places = Map<string, { file: string; sheet: string; lines: Set<number> }>;
function addPlace(places: Places, file: string, sheet: string, line: number): void {
  const k = `${file}\u0000${sheet}`;
  let p = places.get(k);
  if (!p) places.set(k, (p = { file, sheet, lines: new Set() }));
  p.lines.add(line);
}

const sameNumber = (a: number | undefined, b: number | undefined): boolean => a === b;

/**
 * The columns of the mapping that have a role other than ignore and that nothing of this conversion reads (headers, in column order). It is computed from
 * what the conversion reads, not from a list of roles, so a role added later is reported until it is read:
 *   every shape   latitude, longitude, the date (or datetime) and the time, the station, cruise and sample code: the FIRST column of each (a second one is not read)
 *   wide          the taxon header columns
 *   long          the taxon cell, the quantity, the life stage, the qualifier, the occurrenceID and the taxon ID: the first of each
 *   both          the depth columns that the depth reader uses; the measured-variable columns (stage 5: they are written as eMoF rows on the sample event; a pressure column is not);
 *                 the effort column only when the sheet's sample size is set to "a column"
 * quantityType is read for information only and written nowhere, so it is never in the set.
 * A PROFILE sheet (stage 6) reads: latitude, longitude, date, time, station, cruise, the code column, the depth columns, the FIRST pressure column and the measured
 * variables. Everything else with a role (a taxon, quantity, effort, life stage, qualifier or occurrenceID column, a second pressure column) is reported here, so no column of a
 * profile file is dropped silently.
 */
/** The columns this conversion reads (any role): the same set CONV-COLUMN-NOT-EXPORTED is computed from, so the ledger and that finding cannot disagree about which column is written. */
function readColumns(sin: ConvertSheetInput, cols: Cols, specs: ReturnType<typeof specsOf>, ownCount = false): Set<number> {
  const used = new Set<number>();
  const use = (s: { index: number } | undefined): void => void (s && used.add(s.index));
  for (const s of [specs.lat, specs.lon, specs.when, specs.dateParts?.year, specs.dateParts?.month, specs.dateParts?.day, specs.time, specs.station, specs.cruise, specs.sampleId]) use(s);
  // a hemisphere column is read together with its coordinate (dataset.ts metaParser); without the coordinate it is read by nothing
  if (specs.lat) use(specs.latHemi);
  if (specs.lon) use(specs.lonHemi);
  if (sin.profile !== undefined) use(cols.pressure);
  else if (sin.shape === 'wide') for (const c of cols.taxonHeaders) use(c);
  else for (const s of [cols.taxonCell, cols.quantity, cols.lifeStage, cols.qualifier, cols.occurrenceId, cols.taxonId]) use(s);
  for (const v of cols.variables) use(v);
  // a sheet that carries a picked key reads those columns (profile sheets take no key)
  if (sin.profile === undefined) for (const i of keyColumns(sin.sampleKey)) use({ index: i });
  use(cols.replicate);
  // a flat sheet (taxon, date or position and measurement columns together) reads its eMoF columns onto the occurrence of each row (emofSheet.ts flatMeasurements)
  if (isFlatSheet(sin)) for (const c of sin.mapping.columns) if (EMOF_ROLE_KINDS.has(c.role.kind)) use(c);
  for (const i of termColumnIndexes(sin)) use({ index: i });
  // a biomass column is an eMoF row of each occurrence of a long sheet that has a quantity column; anywhere else it is not read and is said
  if (sin.profile === undefined && sin.shape === 'long' && (cols.quantity !== undefined || sin.presenceOnly === true || ownCount) && cols.taxonCell !== undefined) for (const b of [...cols.biomass, ...cols.occVars]) use(b);
  use(cols.seafloor);
  if (cols.depthMin && cols.depthMax) {
    use(cols.depthMin);
    use(cols.depthMax);
  } else use(cols.depthPlain ?? cols.depthMin ?? cols.depthMax);
  if (sin.profile === undefined && sin.quantity?.effort?.source === 'column') use(cols.effort);
  return used;
}

/**
 * A column the header does not name (IN-HEADER-SHORT: it was added by the tool). The columns a confirmed join appends to the results sheet stand after it and are named by the description sheet's
 * header, so they are never unnamed.
 */
function isUnnamedColumn(sin: ConvertSheetInput, sheet: RawSheet, index: number): boolean {
  return sheet.unnamedFrom !== undefined && index >= sheet.unnamedFrom && !(sin.sampleJoin !== undefined && index >= sin.sampleJoin.results.width);
}

/** A workbook's column right of the last named header cell (IN-COLUMN-NO-HEADER): it has no IN-HEADER-SHORT behind it, so it is said as a column with no name, by its letter, like an empty header. */
function isWorkbookNoHeader(sin: ConvertSheetInput, sheet: RawSheet, index: number): boolean {
  return sin.file.kind === 'xlsx' && isUnnamedColumn(sin, sheet, index);
}

function unreadColumns(sin: ConvertSheetInput, cols: Cols, specs: ReturnType<typeof specsOf>, ownCount = false): string[] {
  const used = readColumns(sin, cols, specs, ownCount);
  const consumed = sin.sampleJoin?.consumed;
  const named = sin.mapping.columns.filter((c) => c.role.kind !== 'ignore' && !used.has(c.index)).map((c) => c.header.trim());
  // two kinds of IGNORED column that hold data are said as well, so that nothing is left out without a word: a column with an empty header (shown by its letter in brackets: "[E]"), and
  // a second quantity column (a "Biomass [g]" next to a count: one quantity column is read per sheet). Columns the short-header detection added (IN-HEADER-SHORT, CONV-COLUMN-UNNAMED) are said by those.
  const sheet = sin.file.sheets.find((s) => s.name === sin.sheet);
  const holdsData = (index: number): boolean => sheet !== undefined && sheet.rows.some((r) => !isBlankCell(r.cells[index] ?? null));
  const left = sin.mapping.columns.flatMap((c) => {
    if (c.role.kind !== 'ignore' || used.has(c.index) || consumed?.has(c.index) === true) return [];
    const noHeader = sheet !== undefined && isWorkbookNoHeader(sin, sheet, c.index);
    if (sheet !== undefined && !noHeader && isUnnamedColumn(sin, sheet, c.index)) return [];
    if (c.header.trim() === '' || noHeader) return holdsData(c.index) && !chosenIgnore(sin, c.index) ? [`[${columnLetters(c.index)}]`] : [];
    if (sin.profile === undefined && isQuantityHeader(c.header) && holdsData(c.index) && !chosenIgnore(sin, c.index)) return [c.header.trim()];
    return [];
  });
  return [...named, ...left];
}

/**
 * The columns set to ignore that hold a value (a Cast, a Layer, a Replicate that separates no rows, a comment): not written, and named by CONV-COLUMN-IGNORED so that no column leaves without a word.
 * A column without a header, one past the short-header detection and a second quantity column are named by CONV-COLUMN-NOT-EXPORTED already, and are not named twice.
 */
export const IGNORED_NAMED_MAX = 20;
/** A column the person set to ignore (see ConvertSheetInput.ignoreChosen); with no list, every ignore is the converter's proposal. */
const chosenIgnore = (sin: ConvertSheetInput, index: number): boolean => sin.ignoreChosen?.includes(index) === true;
function ignoredColumns(sin: ConvertSheetInput, cols: Cols, specs: ReturnType<typeof specsOf>, unexported: readonly string[], ownCount = false, namedElsewhere: readonly string[] = []): { chosen?: ReturnType<typeof ignoredParams>; proposed?: ReturnType<typeof ignoredParams> } {
  const used = readColumns(sin, cols, specs, ownCount);
  const sheet = sin.file.sheets.find((s) => s.name === sin.sheet);
  if (sheet === undefined) return {};
  // a column that CONV-COLUMN-YEAR-IGNORED, CONV-COLUMN-NUMBER-IGNORED or CONV-TAXON-ATTRIBUTE-IGNORED names is named by that finding only, so it needs one acceptance, not two
  const taken = new Set([...unexported, ...namedElsewhere]);
  const chosen: string[] = [];
  const proposed: string[] = [];
  for (const c of sin.mapping.columns) {
    if (c.role.kind !== 'ignore' || used.has(c.index) || sin.sampleJoin?.consumed.has(c.index) === true) continue;
    const noHeader = isWorkbookNoHeader(sin, sheet, c.index);
    if (!noHeader && isUnnamedColumn(sin, sheet, c.index)) continue;
    const header = noHeader ? '' : c.header.trim();
    const holds = sheet.rows.some((r) => !isBlankCell(r.cells[c.index] ?? null));
    // a column with an empty header is named by CONV-COLUMN-NOT-EXPORTED while it is the converter's proposal; the person's own is named here by its letter
    if (header === '') {
      if (holds && chosenIgnore(sin, c.index)) chosen.push(`[${columnLetters(c.index)}]`);
      continue;
    }
    if (taken.has(header) || !holds) continue;
    (chosenIgnore(sin, c.index) ? chosen : proposed).push(header);
  }
  return { chosen: ignoredParams(chosen), proposed: ignoredParams(proposed) };
}

/** The separator of the full list of names kept beside the text, so that a name can be taken out later without cutting the text apart. */
const NAME_SEP = '\u001f';
function ignoredParams(names: readonly string[]): { count: number; columns: string; names: string } | undefined {
  if (names.length === 0) return undefined;
  return { count: names.length, columns: names.length > IGNORED_NAMED_MAX ? `${names.slice(0, IGNORED_NAMED_MAX).join(', ')}, …` : names.join(', '), names: names.join(NAME_SEP) };
}

/**
 * A column that tells rows apart (the one CONV-ID-DUPLICATE names as ignored) is named by that finding, which blocks and says what to do: it is taken out of CONV-COLUMN-IGNORED, so that a column is
 * named once. The finding disappears when no column is left.
 */
function nameOnce(findings: readonly Finding[]): Finding[] {
  const taken = new Set<string>();
  for (const f of findings) if (f.ruleId === 'CONV-ID-DUPLICATE' && typeof f.params.column === 'string') taken.add(`${f.file}\u0000${f.sheet}\u0000${f.params.column}`);
  if (taken.size === 0) return [...findings];
  const out: Finding[] = [];
  for (const f of findings) {
    if (f.ruleId !== 'CONV-COLUMN-IGNORED' && f.ruleId !== 'CONV-COLUMN-IGNORED-PROPOSED') {
      out.push(f);
      continue;
    }
    const left = String(f.params.names ?? '').split(NAME_SEP).filter((n) => !taken.has(`${f.file}\u0000${f.sheet}\u0000${n}`));
    const params = ignoredParams(left);
    if (params !== undefined) out.push({ ...f, params });
  }
  return out;
}

/**
 * A long sheet whose sample events are close to its occurrences: at least SPLIT_MIN_OCCURRENCES occurrences, events of at least SPLIT_RATIO of them, and at least SPLIT_SHARED of the events
 * sharing station, date and depth with another event. One taxon per sample is possible (a sheet of one species caught per haul), but then the events differ in station, date or depth; events that
 * repeat all three are rows of one sample. A replicate is counted as the sample it belongs to, so a sheet of replicates is not a split.
 */
export const SPLIT_MIN_OCCURRENCES = 30;
export const SPLIT_RATIO = 0.8;
export const SPLIT_SHARED = 0.5;
/** In a place of several events, the events whose taxon already stood in an earlier event of the place: at most this share for the place to count as one sample cut into rows. */
export const SPLIT_REPEAT_SHARE = 0.5;
export function sampleSplitOf(
  sites: readonly SampleSite[],
  occurrenceCount: number,
  taxaOf: (eventId: string) => readonly string[] = () => [],
  rows?: { taxonRows: number; distinctTaxa: number; rowsOf: (eventId: string) => number },
): { events: number; occurrences: number; ratio: string; shared: number } | undefined {
  const parents = new Map<string, SampleSite>();
  for (const s of sites) if (!parents.has(s.parentSample?.id ?? s.id)) parents.set(s.parentSample?.id ?? s.id, s);
  const events = parents.size;
  if (occurrenceCount < SPLIT_MIN_OCCURRENCES || events < SPLIT_RATIO * occurrenceCount) return undefined;
  // a sample cut into rows has ONE taxon row per event (zeros included); a design of correct codes has a list of taxa per event (a fixed list, a few taxa per grab). At least 90% of the events
  // must hold exactly one row for the check to speak at all.
  if (rows !== undefined) {
    let single = 0;
    for (const id of parents.keys()) if (rows.rowsOf(id) === 1) single++;
    if (single < 0.9 * events) return undefined;
  }
  // events at one PLACE: station, date, the time as written (a time column that gives no date still tells visits apart), depth and position
  const byPlace = new Map<string, SampleSite[]>();
  const placeOf = (s: SampleSite): string => [s.cruiseCode ?? '', s.stationCode ?? '', s.date?.iso ?? '', s.whenText ?? '', s.depthMin ?? '', s.depthMax ?? '', s.lat ?? '', s.lon ?? '', s.eventType === 'replicate' ? s.code : ''].join('\u0001');
  for (const s of parents.values()) {
    const k = placeOf(s);
    const list = byPlace.get(k);
    if (list) list.push(s);
    else byPlace.set(k, [s]);
  }
  // several events at a place are one sample cut into rows when few of them repeat a taxon of an earlier one (a taxon seen again at the same place is more likely another sample)
  let shared = 0;
  for (const list of byPlace.values()) {
    if (list.length < 2) continue;
    const seen = new Set<string>();
    let repeated = 0;
    for (const s of list) {
      // the taxa are kept by the sample (a replicate belongs to its parent)
      const taxa = new Set(taxaOf(s.parentSample?.id ?? s.id));
      if ([...taxa].some((t) => seen.has(t))) repeated++;
      for (const t of taxa) seen.add(t);
    }
    // the first event of a place cannot repeat, so the share is taken of the others: two tows of one species at one place are two samples, not one cut into two rows
    if (repeated <= SPLIT_REPEAT_SHARE * (list.length - 1)) shared += list.length;
  }
  // more sample events than occurrences is strong evidence alone: events were made for rows that give no occurrence (zeros left out), one per row
  // (only when the events are nearly one per taxon row of a sheet of several taxa: a sheet of correct codes with most values zero has more events than occurrences too)
  const strong = events > occurrenceCount && rows !== undefined && rows.distinctTaxa >= 2 && events >= SPLIT_RATIO * rows.taxonRows;
  if (!strong && shared < SPLIT_SHARED * events) return undefined;
  return { events, occurrences: occurrenceCount, ratio: `${Math.round((100 * events) / occurrenceCount)}%`, shared };
}

interface StationSheet {
  file: string;
  sheet: string;
  rows: DataRow[];
}

const SHEET_LINE_STEP = 10_000_000;

/**
 * The station checks of /check for the whole upload: each sheet on its own, and, when more than one sheet has station rows, the rows of all of them together, so that a station written
 * with a flipped sign on one sheet and not on the other is found (they build the same parent station). A finding of the joint pass is split back into the lines of each sheet, and one that a
 * sheet already has on its own is not said twice.
 */
function stationFindingsOf(sheets: readonly StationSheet[], farIds: ReadonlySet<string> = new Set()): Finding[] {
  const out: Finding[] = [];
  const said = new Set<string>();
  for (const sh of sheets) {
    const own = checkStationRows(sh.file, sh.sheet, sh.rows);
    for (const f of [...own, ...checkSignMirror(sh.file, sh.sheet, sh.rows, own)]) {
      out.push(f);
      said.add(`${f.ruleId}\u0000${f.value ?? ''}\u0000${sh.file}\u0000${sh.sheet}`);
    }
  }
  const withRows = sheets.filter((sh) => sh.rows.length > 0);
  if (withRows.length < 2) return out;
  const joint = withRows.flatMap((sh, i) => sh.rows.map((r) => ({ ...r, line: i * SHEET_LINE_STEP + r.line })));
  for (const f of checkStationRows(withRows[0].file, withRows[0].sheet, joint)) {
    const bySheet = new Map<number, number[]>();
    for (const l of f.lines ?? []) {
      const i = Math.floor(l / SHEET_LINE_STEP);
      bySheet.set(i, [...(bySheet.get(i) ?? []), l - i * SHEET_LINE_STEP]);
    }
    if (bySheet.size === 0) {
      // a spread has no lines: it is said once, on the sheets that hold the station
      const holding = withRows.filter((sh) => sh.rows.some((r) => r.station === f.value));
      if (holding.length === 0 || holding.some((sh) => said.has(`${f.ruleId}\u0000${f.value ?? ''}\u0000${sh.file}\u0000${sh.sheet}`))) continue;
      // a station far from its biology station (CONV-PROFILE-STATION-FAR) is the same fact as a spread across the sheets: matched by the station's event ID (cruise and station), and only
      // for this joint finding, never for a sheet's own spread (a different fact)
      const ids = holding.flatMap((sh) => sh.rows.filter((r) => r.station === f.value).map((r) => stationEventId(r.cruise, r.station as string)));
      if (f.ruleId.startsWith('ROW-STATION-SPREAD') && ids.some((id) => farIds.has(id))) continue;
      // sheets of the same name are told apart by their file
      const names = holding.map((sh) => sh.sheet);
      const clash = new Set(names).size < names.length;
      out.push({ ...f, file: [...new Set(holding.map((sh) => sh.file))].join(', '), sheet: holding.map((sh) => (clash ? `${sh.file}: ${sh.sheet}` : sh.sheet)).join(', ') });
      continue;
    }
    for (const [i, lines] of bySheet) {
      const sh = withRows[i];
      if (said.has(`${f.ruleId}\u0000${f.value ?? ''}\u0000${sh.file}\u0000${sh.sheet}`)) continue;
      out.push({ ...f, file: sh.file, sheet: sh.sheet, lines });
    }
  }
  return out;
}


/**
 * A column the sheet reads as a TIME of day whose cells hold full dates ("2003-01-17T00:00:00Z", "17.01.2003 08:30", a spreadsheet serial 37638.35), while no column is the date: every event
 * would be written without eventDate and the date that is in the file would be lost silently. A cell counts as a date when the date parser reads it (ISO, DD.MM.YYYY, D/M/YYYY and
 * M/D/YYYY when one part decides the order, with or without a time; a year alone is not a date) or when it is a serial number of the 1954-2118 range; the placeholder dates of a spreadsheet
 * or an epoch are times. `count` are the cells that hold a date, `lines` their lines, `filled` all the filled cells. Dates written in a form the parser does not read ("20030117 0830", "Jan 17 2003", "01/17/2003 8:30 AM") are counted too, so that they are not lost in silence ("2003/01/17" is read).
 */
function timeColumnWithDates(sheet: RawSheet, specs: ReturnType<typeof specsOf>, declared?: DeclaredOrder): { header: string; count: number; filled: number; lines: number[] } | undefined {
  if (specs.time === undefined || specs.when !== undefined || specs.dateParts?.year !== undefined) return undefined;
  const index = specs.time.index;
  const formatted = sheet.dateFormatted?.[index] === true;
  const cells = sheet.rows.map((r) => r.cells[index] ?? null);
  const order = columnOrder(sheet, index, declared);
  const lines: number[] = [];
  let filled = 0;
  sheet.rows.forEach((r, i) => {
    const c = cells[i];
    if (isBlankCell(c)) return;
    filled++;
    if (typeof c === 'number') {
      // a serial with a date part, in a column the workbook formats as a date; a plain number (63000, HHMMSS, seconds of the day) is a time
      if (formatted && dateFormattedAt(sheet, r, index) && c >= 1) lines.push(r.line);
      return;
    }
    if (isEpochPlaceholder(c)) return;
    const d = parseDate(c, { date1904: false, dateFormatted: false, ...(order === 'unknown' ? {} : { order }) });
    if (!('error' in d) && d.precision !== 'year') lines.push(r.line);
    // a date written out that no reader reads ('20030117 0830', 'Jan 17 2003', '01/17/2003 8:30 AM'): said here, not lost in silence. As a date and time it is then named by
    // ROW-DATE-UNPARSEABLE, with the cells that do not read; no day/month order is guessed for it
    else if ('error' in d && looksLikeUnreadDate(c)) lines.push(r.line);
  });
  return lines.length > 0 ? { header: specs.time.header, count: lines.length, filled, lines } : undefined;
}

/** At least half of the filled cells of the time column hold a date: blocks; fewer: the cells that do are listed (their date would be lost). */
function timeDatesFinding(t: { header: string; count: number; filled: number; lines: number[] }, base: { file: string; sheet: string }): Finding {
  return t.count * 2 >= t.filled
    ? makeConvertFinding('CONV-TIME-HOLDS-DATES', { ...base, field: t.header, params: { count: t.count } })
    : makeConvertFinding('CONV-TIME-SOME-DATES', { ...base, field: t.header, lines: t.lines, params: { count: t.count } });
}

/** The row of an accepted sheet line as the station checks of /check read it (station, cruise, position, date). */
function stationRowOf(file: string, sheet: string, line: number, m: Meta, station: string, cruise: string | undefined): DataRow {
  return {
    file,
    sheet,
    line,
    station,
    ...(cruise === undefined ? {} : { cruise }),
    ...(m.lat === undefined ? {} : { lat: m.lat }),
    ...(m.lon === undefined ? {} : { lon: m.lon }),
    ...(m.latDecimals === undefined ? {} : { latDecimals: m.latDecimals }),
    ...(m.lonDecimals === undefined ? {} : { lonDecimals: m.lonDecimals }),
    ...(m.datetime === undefined ? {} : { datetime: m.datetime }),
    values: {},
  };
}

/** The depth of a row: one depth column gives min = max, a pair of bound columns gives both. Text that is not a number is reported (ROW-NON-NUMERIC / ROW-NA-VARIANT). */
export interface DepthRead {
  min?: number;
  max?: number;
  decimals?: number;
  minText?: string;
  maxText?: string;
  /** The depth as the sheet wrote it, with its unit ("31.5 fm"): present only when a column of the sheet is converted to metres (verbatimDepth). */
  verbatim?: { min?: string; max?: string };
}
type DepthCol = NonNullable<Cols['depthMin']>;
/** The depth columns the reader uses: a pair of bounds, or one bound alone, or the plain column. */
function usedDepthColumns(cols: Cols): DepthCol[] {
  if (cols.depthMin && cols.depthMax) return [cols.depthMin, cols.depthMax];
  if (!cols.depthPlain && (cols.depthMin || cols.depthMax)) return [(cols.depthMin ?? cols.depthMax) as DepthCol];
  return cols.depthPlain ? [cols.depthPlain] : [];
}
/** The unit text a depth column states other than metres, with the exact factor to metres when the converter knows one. */
const nonMetreDepth = (d: DepthCol | undefined): { unit: string; factor: DepthUnitFactor | undefined } | undefined =>
  d?.unit === undefined || d.unit.trim() === '' || isMetreUnit(d.unit) ? undefined : { unit: d.unit.trim(), factor: depthUnitFactor(d.unit) };
const negateText = (t: string): string => (t.startsWith('-') ? t.slice(1) : /[1-9]/.test(t) ? `-${t}` : t);

export function depthReader(cols: Cols, dc: boolean, collector: Collector, sheetName: string): (row: RawRow) => DepthRead {
  // a depth column in a unit with an exact factor is converted to metres and the original is kept in verbatimDepth; every other unit is blocked (CONV-DEPTH-UNIT) before this reads a value
  const converting = usedDepthColumns(cols).some((d) => nonMetreDepth(d)?.factor !== undefined);
  return (row: RawRow): DepthRead => {
    const read = (d: DepthCol): { v: number; decimals: number; text?: string; verbatim?: string } | undefined => {
      const cell = row.cells[d.index] ?? null;
      if (isBlankCell(cell)) return undefined;
      const p = parseNumber(cell, dc);
      if (p.status === 'ok') {
        const factor = nonMetreDepth(d)?.factor;
        const written = sourceNumberText(cell, dc, p.value);
        const verbatim = converting ? { verbatim: `${typeof cell === 'string' ? cell.trim() : String(cell)} ${nonMetreDepth(d)?.unit ?? 'm'}` } : {};
        if (factor !== undefined) {
          const exact = written === undefined ? undefined : convertDepthText(written, factor);
          const metres = exact === undefined ? Number((p.value * Number(factor.factor)).toFixed(6)) : Number(exact);
          const v = d.positive === 'up' ? (metres === 0 ? 0 : -metres) : metres;
          const text = exact === undefined ? undefined : d.positive === 'up' ? negateText(exact) : exact;
          return { v, decimals: p.decimals + factor.denominatorDigits, ...(text === undefined ? {} : { text }), ...verbatim };
        }
        const v = d.positive === 'up' ? (p.value === 0 ? 0 : -p.value) : p.value;
        const text = sourceNumberText(cell, dc, v);
        return { v, decimals: p.decimals, ...(text === undefined ? {} : { text }), ...verbatim };
      }
      if (p.status === 'non-numeric') collector.add('ROW-NON-NUMERIC', sheetName, d.header, row.line, p.token);
      else if (p.status === 'na-variant') collector.add('ROW-NA-VARIANT', sheetName, d.header, row.line, p.token);
      return undefined;
    };
    if (cols.depthMin && cols.depthMax) {
      const lo = read(cols.depthMin);
      const hi = read(cols.depthMax);
      const decimals = Math.max(lo?.decimals ?? 0, hi?.decimals ?? 0);
      const verbatim = lo?.verbatim !== undefined || hi?.verbatim !== undefined ? { verbatim: { ...(lo?.verbatim === undefined ? {} : { min: lo.verbatim }), ...(hi?.verbatim === undefined ? {} : { max: hi.verbatim }) } } : {};
      return { ...(lo ? { min: lo.v } : {}), ...(hi ? { max: hi.v } : {}), ...(lo || hi ? { decimals } : {}), ...(lo?.text === undefined ? {} : { minText: lo.text }), ...(hi?.text === undefined ? {} : { maxText: hi.text }), ...verbatim };
    }
    // one plain depth column: min = max. A sheet with only ONE BOUND (only a top, or only a bottom) writes that end and no other: the other end is never made up
    if (!cols.depthPlain && (cols.depthMin || cols.depthMax)) {
      const isMin = cols.depthMin !== undefined;
      const b = read((isMin ? cols.depthMin : cols.depthMax) as DepthCol);
      if (!b) return {};
      return { ...(isMin ? { min: b.v } : { max: b.v }), decimals: b.decimals, ...(b.text === undefined ? {} : isMin ? { minText: b.text } : { maxText: b.text }), ...(b.verbatim === undefined ? {} : { verbatim: isMin ? { min: b.verbatim } : { max: b.verbatim } }) };
    }
    const only = cols.depthPlain;
    const one = only ? read(only) : undefined;
    return one ? { min: one.v, max: one.v, decimals: one.decimals, ...(one.text === undefined ? {} : { minText: one.text, maxText: one.text }), ...(one.verbatim === undefined ? {} : { verbatim: { min: one.verbatim, max: one.verbatim } }) } : {};
  };
}

/**
 * The depth-unit findings of a sheet: a unit the converter converts (an exact factor) is said as CONV-DEPTH-CONVERTED with the first value of the column as an example; any other unit
 * that is not metres blocks (CONV-DEPTH-UNIT).
 */
function depthUnitFindings(cols: Cols, rows: readonly RawRow[], dc: boolean, base: { file: string; sheet: string }): Finding[] {
  const out: Finding[] = [];
  for (const d of [cols.depthMin, cols.depthMax, cols.depthPlain]) {
    const nm = nonMetreDepth(d);
    if (d === undefined || nm === undefined) continue;
    if (nm.factor === undefined) {
      out.push(makeConvertFinding('CONV-DEPTH-UNIT', { ...base, field: d.header, params: { unit: nm.unit } }));
      continue;
    }
    // the example is what is written: the first value of the column, its result in metres with the sign the role gives it
    let example: string | undefined;
    for (const r of rows) {
      const cell = r.cells[d.index] ?? null;
      if (isBlankCell(cell)) continue;
      const p = parseNumber(cell, dc);
      if (p.status !== 'ok') continue;
      const written = sourceNumberText(cell, dc, p.value) ?? String(p.value);
      const exact = convertDepthText(written, nm.factor) ?? String(Number((p.value * Number(nm.factor.factor)).toFixed(6)));
      example = `${written} ${nm.factor.symbol} = ${d.positive === 'up' ? negateText(exact) : exact} m`;
      break;
    }
    // a column with no number in it converts nothing: nothing to accept
    if (example === undefined) continue;
    out.push(makeConvertFinding('CONV-DEPTH-CONVERTED', { ...base, field: d.header, params: { unit: nm.unit, symbol: nm.factor.symbol, factor: nm.factor.factor, example } }));
  }
  return out;
}

/** The depth below the seafloor of one row: the distance above the surface in metres as text (negative below), and the number as written with its unit (for a level ID). */
interface SeafloorRead {
  /** minimum = maximumDistanceAboveSurfaceInMeters */
  text: string;
  /** the number as written ("0.5") and the unit it was written in */
  plain: string;
  unit: SeafloorUnit;
  value: number;
  direction: SeafloorDirection;
}

/**
 * Reads the depth-below-seafloor column of a sheet (core/convert/seafloor.ts). A unit that is not cm or m (or none) refuses the whole column (CONV-SEAFLOOR-UNIT, nothing is
 * written from it); a number with no exact plain text (an exponent) refuses that cell (CONV-SEAFLOOR-VALUE); text and NA are reported like any number cell. Both signs are written (counted
 * downwards a negative number is a position above the seafloor); a column that has both is said once, with the count and the lines of the minority sign (CONV-SEAFLOOR-SIGNS, not blocking).
 */
function seafloorReader(cols: Cols, dc: boolean, collector: Collector, base: { file: string; sheet: string }): { read: (row: RawRow) => SeafloorRead | undefined; findings: () => Finding[] } {
  const col = cols.seafloor;
  const unit = seafloorUnitOf(col?.unit);
  const notation = new Lines();
  const negatives = new Lines();
  const positives = new Lines();
  return {
    read: (row) => {
      if (!col || unit === undefined) return undefined;
      const cell = row.cells[col.index] ?? null;
      if (isBlankCell(cell)) return undefined;
      const p = parseNumber(cell, dc);
      if (p.status === 'non-numeric') collector.add('ROW-NON-NUMERIC', base.sheet, col.header, row.line, p.token);
      else if (p.status === 'na-variant') collector.add('ROW-NA-VARIANT', base.sheet, col.header, row.line, p.token);
      if (p.status !== 'ok') return undefined;
      const plain = sourceNumberText(cell, dc, p.value);
      const m = seafloorMetres(plain, unit, col.positive);
      if (!m.ok) {
        notation.add(base.file, base.sheet, col.header, row.line, String(cell).trim());
        return undefined;
      }
      if (p.value < 0) negatives.add(base.file, base.sheet, col.header, row.line);
      else if (p.value > 0) positives.add(base.file, base.sheet, col.header, row.line);
      return { text: m.text, plain: plain as string, unit, value: p.value, direction: col.positive };
    },
    findings: () => [
      ...(col && unit === undefined ? [makeConvertFinding('CONV-SEAFLOOR-UNIT', { ...base, field: col.header, params: { unit: col.unit ?? 'none' } })] : []),
      // both signs in one column: the minority sign (the one with fewer cells; on a tie, the positive one) is said, so the user can check the direction
      ...(col && negatives.size > 0 && positives.size > 0
        ? (() => {
            const neg = negatives.entries()[0];
            const pos = positives.entries()[0];
            const minority = neg.lines.length < pos.lines.length ? neg : pos;
            const minorityNegative = minority === neg;
            const direction = col.positive;
            // counted downwards a negative number is above the seafloor and a positive one below; counted upwards the other way round
            const side = (direction === 'down') === minorityNegative ? 'above' : 'below';
            return [makeConvertFinding('CONV-SEAFLOOR-SIGNS', { file: minority.file, sheet: minority.sheet, field: minority.field, lines: minority.lines, params: { count: minority.lines.length, direction, side, ...(neg.lines.length === pos.lines.length ? { tie: 'yes' } : {}) } })];
          })()
        : []),
      ...notation.entries().map((e) => makeConvertFinding('CONV-SEAFLOOR-VALUE', { file: e.file, sheet: e.sheet, field: e.field, lines: e.lines, value: e.examples[0] ?? '', params: { count: e.lines.length, reason: 'notation' } })),
    ],
  };
}

/** A measured-variable column of a sheet with what the user confirmed for it (stage 5): read the same way on a biology sheet and a profile sheet. */
interface VarState {
  v: Spec & { name: string; unit?: string; p01?: string };
  type: NercPick | undefined;
  unit: NercPick | undefined;
  written: boolean;
}

/**
 * What the variables written on a sheet say: those without a confirmed identifier are said (warnings to accept), the identifiers that were written are counted, and a
 * confirmed concept whose label contradicts the column's unit is said once per column. `extraNoUnit` are units of written columns that have no verified identifier by
 * nature (the unit of a pressure that is not decibars).
 */
function reportVariables(varState: readonly VarState[], base: { file: string; sheet: string }, extraNoUnit: readonly string[], nercStats: { columns: number; typeIds: number; unitIds: number; nvsIds: number }): Finding[] {
  const out: Finding[] = [];
  const noType: string[] = [];
  const noUnit: string[] = [];
  for (const st of varState) {
    if (!st.written) continue;
    nercStats.columns++;
    if (st.type) {
      nercStats.typeIds++;
      if (st.type.source === 'nvs') nercStats.nvsIds++;
    } else if (!noType.includes(st.v.name)) noType.push(st.v.name);
    if (st.unit) {
      nercStats.unitIds++;
      if (st.unit.source === 'nvs') nercStats.nvsIds++;
    } else if (st.v.unit !== undefined && !noUnit.includes(st.v.unit)) noUnit.push(st.v.unit);
  }
  for (const u of extraNoUnit) if (!noUnit.includes(u)) noUnit.push(u);
  if (noType.length > 0) out.push(makeConvertFinding('CONV-NERC-UNKNOWN', { ...base, params: { what: noType.join(', ') } }));
  // a code the header names with `SDN:P01::` / `SDN:P06::` that is not of the shape of its collection (no concept page exists): said once per column and code; nothing is written from it
  for (const st of varState) {
    if (!st.written) continue;
    for (const bad of badHeaderCodes(st.v.header)) {
      out.push(makeConvertFinding('CONV-NERC-CODE-MALFORMED', { ...base, field: st.v.header, params: { column: stripTypeSuffix(st.v.header), code: bad.code, collection: bad.collection, length: bad.length } }));
    }
  }
  // a confirmed concept whose label says "per unit mass" (or volume) for a column whose unit is per volume (or mass): said once per column, the pair is the user's
  for (const st of varState) {
    if (!st.written || !st.type || st.v.unit === undefined) continue;
    if (unitContradictsConcept(pickLabel(st.type), st.v.unit)) {
      out.push(makeConvertFinding('CONV-NERC-UNIT-MISMATCH', { ...base, field: st.v.header, params: { column: stripTypeSuffix(st.v.header), code: st.type.id.split('/')[6], unit: st.v.unit } }));
    }
  }
  for (const unit of noUnit) out.push(makeConvertFinding('CONV-UNIT-NO-P06', { ...base, params: { unit } }));
  return out;
}

/** Every filled cell of the column is a positive whole number, and there is at least one. */
function looksLikeAphiaIds(sheet: RawSheet, index: number): boolean {
  let n = 0;
  for (const row of sheet.rows) {
    const t = text(row.cells[index]);
    if (t === undefined) continue;
    if (!/^[1-9]\d*$/.test(t)) return false;
    n++;
  }
  return n > 0;
}

/**
 * The text of a number cell to write, when the value came from this ONE cell: a plain decimal number (an optional sign, digits, an optional point and digits;
 * no exponent, no thousands mark), with the decimal comma turned into a point and nothing else tidied but this: a leading plus sign is dropped, leading zeros
 * before the integer part are dropped (007.5 is 7.5; 0.5 stays), a missing integer part is a 0 (.5 is 0.5) and a bare trailing point is dropped (5. is 5).
 * Every digit after the point is kept (54.10 stays 54.10). Undefined otherwise (degrees and minutes, a flipped depth sign, a number written another way):
 * the caller then writes the parsed value with the precision the reader counted.
 */
export function sourceNumberText(raw: RawCell | undefined, decimalComma: boolean, value: number | undefined): string | undefined {
  if (value === undefined || raw === null || raw === undefined) return undefined;
  if (typeof raw === 'number') return raw === value && !/e/i.test(String(raw)) ? String(raw) : undefined;
  const t = raw.trim();
  const out = decimalComma ? t.replace(',', '.') : t;
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(out)) return undefined;
  const negative = out.startsWith('-');
  const [intPart, fraction = ''] = out.replace(/^[+-]/, '').split('.');
  const whole = intPart.replace(/^0+(?=\d)/, '') || '0';
  const tidy = `${whole}${fraction === '' ? '' : `.${fraction}`}`;
  const signed = negative && Number(tidy) !== 0 ? `-${tidy}` : tidy;
  return Number(signed) === value ? signed : undefined;
}

/** A WoRMS entry the page sent that may be written: a positive whole AphiaID and, when it carries a name, a name that is one line of text (the worker does not trust the page). */
const validEntry = (e: { aphiaId: number; scientificName?: string }): boolean => Number.isSafeInteger(e.aphiaId) && e.aphiaId >= 1 && (e.scientificName === undefined || isWritableName(e.scientificName));

/** The taxon names of every sheet, as the page lists them for approval (distinct, first-seen order). */
export function listSplits(input: Pick<ConvertInput, 'sheets' | 'approvedSplits'>): SplitEntry[] {
  const names: string[] = [];
  for (const s of input.sheets) {
    if (s.profile !== undefined) continue; // a profile sheet's taxon columns are not read (CONV-COLUMN-NOT-EXPORTED says so)
    const sheet = s.file.sheets.find((x) => x.name === s.sheet);
    if (!sheet) continue;
    const cols = colsOf(s.mapping, sheet.header);
    if (s.shape === 'wide') {
      for (const n of taxonColumnNames(s.file, sheet, cols.taxonHeaders).values()) names.push(n.verbatim);
    } else if (cols.taxonCell) {
      for (const row of sheet.rows) {
        const t = text(row.cells[cols.taxonCell.index]);
        if (t !== undefined) names.push(t);
      }
    }
  }
  return distinctSplits(names, input.approvedSplits);
}

/* ---------- profile sheets (stage 6) ---------- */

/** The state the profile sheets share with the biology pass: the samples (for ID collisions and the station match) and what the profile rows add. */
interface ProfileContext {
  ledger: SheetLedger[];
  /** Position of a sheet in the list handed to convert() (the ledger keeps it so that the handler can reach the original rows of the sheet). */
  inputIndexOf: (sin: ConvertSheetInput) => number;
  /** The station rows of every sheet read, for the station checks (made once per upload, across the sheets that build the same station). */
  stationSheets: StationSheet[];
  samples: ReadonlyMap<string, SampleAcc>;
  findings: Finding[];
  measurements: MofIntent[];
  nercStats: { columns: number; typeIds: number; unitIds: number; nvsIds: number };
  /** The stations of the biology sheets, as eventIDs. */
  bioStations: ReadonlySet<string>;
  /** Level key -> where its row is and what its ID was made of. The key is the ID with a depth or pressure number in its canonical form (10 and 10.0 are one key), so repeated casts are caught whichever way the number was typed. */
  levels: Map<string, LevelInfo>;
  /** The same by the written ID (for a collision with a station or cruise ID, which are compared as written). */
  levelById: Map<string, LevelInfo>;
  /** Repeated level keys: the ID and every row that makes it, with what each row's ID was made of. */
  levelDups: Map<string, { id: string; rows: LevelRow[] }>;
  /** The station level is flattened away: a level then has no station to inherit a date or position from. */
  flattenStation: boolean;
  sites: SampleSite[];
  /** Station eventIDs of profile rows that match a biology station / that match none (each distinct, first-seen order). */
  matched: Set<string>;
  unmatched: Set<string>;
  /** The biology stations by eventID: their own text and cruise, and the position of their first sample that has one. */
  bioStationInfo: ReadonlyMap<string, BioStation>;
  /** The biology stations by cruise and station text without its cast suffix. */
  bioByBase: ReadonlyMap<string, readonly string[]>;
  /** A matched profile station: the biology station it sits under, how it matched, and the position of its first level that has one (for the distance check). */
  matchedAt: Map<string, { bio: string; via: 'exact' | 'cast'; lat?: number; lon?: number; file: string; sheet: string }>;
}

interface BioStation {
  code: string;
  cruise?: string;
  lat?: number;
  lon?: number;
}

/** A station text without a trailing cast number: "PS27/006-6" -> "PS27/006". Only a final "-" and digits. */
export const castBase = (station: string): string => station.trim().replace(/-\d+$/, '');
const baseKey = (cruise: string | undefined, station: string): string => `${cruise ?? ''}\u0000${castBase(station)}`;

/** The biology stations of the samples, by eventID. */
function bioStationsOf(samples: ReadonlyMap<string, SampleAcc>): Map<string, BioStation> {
  const out = new Map<string, BioStation>();
  for (const a of samples.values()) {
    if (a.site.stationCode === undefined) continue;
    const id = stationEventId(a.site.cruiseCode, a.site.stationCode);
    let b = out.get(id);
    if (!b) out.set(id, (b = { code: a.site.stationCode, ...(a.site.cruiseCode === undefined ? {} : { cruise: a.site.cruiseCode }) }));
    if (b.lat === undefined && a.site.lat !== undefined && a.site.lon !== undefined) {
      b.lat = a.site.lat;
      b.lon = a.site.lon;
    }
  }
  return out;
}

/** The eventIDs of the biology stations that share a station text apart from its cast suffix, by cruise and base. */
function bioBases(stations: ReadonlyMap<string, BioStation>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [id, b] of stations) {
    const k = baseKey(b.cruise, b.code);
    const list = out.get(k);
    if (list) list.push(id);
    else out.set(k, [id]);
  }
  return out;
}

/** A profile station farther than this from the biology station it matched is said (the tool's own choice: the distance between two casts of one station is small, and 10 km already means another place). */
export const STATION_FAR_KM = 10;

/** What a level's ID was made of (the user's code column, the depth, the pressure), and for a collision also a sample or a station that has the ID. */
type LevelVia = 'code' | 'depth' | 'pressure' | 'seafloor';
type LevelSource = LevelVia | 'sample' | 'station';
interface LevelInfo {
  id: string;
  via: LevelVia;
  file: string;
  sheet: string;
  line: number;
}
interface LevelRow {
  file: string;
  sheet: string;
  line: number;
  via: LevelSource;
}

/** A number cell read for a level ID: the text written into the ID and the number it stands for (the key of the duplicate check). */
interface Vertical {
  via: 'depth' | 'pressure' | 'seafloor';
  text: string;
  value: number;
  /** What follows the number in the ID: m, dbar, or cmbsf / mbsf (centimetres / metres below the seafloor; cmasf / masf when the sheet counts them upwards and a depth below is negative). The unit is part of the ID, so no two kinds of coordinate give the same ID. */
  suffix: string;
}

/**
 * The vertical coordinate of a profile row for the ID that is made of it (only with the user's explicit approval; CONV-SAMPLE-CODE-MISSING otherwise), chosen PER ROW: the depth
 * when its cell reads as a number, else the pressure when its cell reads as a number AND the pressure column is in decibars (the ID says "dbar", so no other unit can stand
 * there). "NA", a word and an empty cell are no coordinate; a row with neither is not given an ID. The text is the number as the exported numbers are written (a decimal comma
 * becomes a point, a number cell of a workbook is its shortest exact text, 10.5 stays 10.5 and 10.0 stays 10.0); the key of the duplicate check is the number itself, so 10
 * and 10.0 are one depth. Never rounded, never turned into a depth from a pressure.
 */
function verticalOf(row: RawRow, cols: Cols, decimalComma: boolean): Vertical | undefined {
  const read = (spec: Spec | undefined, via: Vertical['via'], suffix: string): Vertical | undefined => {
    if (!spec) return undefined;
    const raw = row.cells[spec.index] ?? null;
    if (isBlankCell(raw)) return undefined;
    const p = parseNumber(raw, decimalComma);
    if (p.status !== 'ok') return undefined;
    return { via, suffix, value: p.value, text: sourceNumberText(raw, decimalComma, p.value) ?? String(p.value) };
  };
  // a sediment or porewater sheet: the depth in the sediment is the coordinate of the level (its water depth is the same for every level of a station); a unit that is not cm or m gives none
  const sfUnit = seafloorUnitOf(cols.seafloor?.unit);
  const seafloor = sfUnit === undefined ? undefined : read(cols.seafloor, 'seafloor', `${sfUnit}${cols.seafloor?.positive === 'up' ? 'asf' : 'bsf'}`);
  // a sediment depth the converter refuses (an exponent: CONV-SEAFLOOR-VALUE) lends no text to an ID, and the row does not fall back to its water depth: it has no depth for the ID
  if (seafloor !== undefined && sourceNumberText(row.cells[cols.seafloor!.index] ?? null, decimalComma, seafloor.value) === undefined) return undefined;
  return seafloor ?? read(cols.depthPlain ?? cols.depthMin ?? cols.depthMax, 'depth', 'm') ?? (isDecibar(cols.pressure?.unit) ? read(cols.pressure, 'pressure', 'dbar') : undefined);
}

/**
 * One profile sheet. Every row with a station is its own event "profile level": parentEventID = its station (`cruise:station`, the same text the biology sheets build, matched
 * EXACTLY on the trimmed station text and the cruise when there is one: nothing is guessed), min = max depth = the row's depth, and the row's own date, time and position when the sheet
 * has them (else the level inherits them from its station). Its measured variables and its pressure are eMoF rows of THAT event. The level's ID is `<station eventID>:<code>` with the
 * code column, else `<station eventID>:<depth as written>m` (or `...dbar`) only when the user approved it for this sheet (never derived from the order of the rows). A station of the sheet that
 * no biology station matches gets its own station event and CONV-PROFILE-STATION-UNMATCHED (a warning to accept) that names it.
 */
function readProfileSheet(sin: ConvertSheetInput, ctx: ProfileContext): void {
  const file = sin.file;
  const sheet: RawSheet | undefined = file.sheets.find((x) => x.name === sin.sheet);
  if (!sheet) return;
  const fileName = file.fileName;
  const dc = file.decimalComma;
  const cols = demoteOccurrenceVars(colsOf(sin.mapping, sheet.header), sin);
  const collector = new Collector(fileName);
  const specs = specsOf(sin.mapping);
  const parse = metaParser(file, sheet, specs, collector, { whenUtc: isUtcBySource(file, specs.when?.header), ...(sin.dayMonthOrder === undefined ? {} : { dayMonthOrder: sin.dayMonthOrder }), ...(sin.yyOrder === undefined ? {} : { yyOrder: sin.yyOrder }) });
  const base = { file: fileName, sheet: sheet.name };
  const depthOf = depthReader(cols, dc, collector, sheet.name);
  const seafloorOf = seafloorReader(cols, dc, collector, base);
  const noSiteDepth = new Lines();
  const levelsBefore = ctx.sites.length;
  const measurementsBefore = ctx.measurements.length;
  const fate = new FateLog(sheet.rows.length);

  ctx.findings.push(...depthUnitFindings(cols, sheet.rows, dc, base));
  const noStation = new Lines();
  const stationRows: DataRow[] = [];
  const timeDates = timeColumnWithDates(sheet, specs, specs.time === undefined ? undefined : sin.dayMonthOrder?.[specs.time.index]);
  if (timeDates !== undefined) ctx.findings.push(timeDatesFinding(timeDates, base));
  const dateOrder = dateOrderRead(sin, sheet, specs, base);
  ctx.findings.push(...dateOrder.findings);
  const noCode = new Lines();
  const tabs = new Lines();
  const summaries = new Lines();
  const keptStats = new Lines();
  const statRows = scanStatisticRows(sheet.rows, indexesOf(specs.sampleId), indexesOf(specs.station), indexesOf(specs.when, specs.dateParts?.year, specs.dateParts?.month, specs.dateParts?.day, specs.time, specs.lat, specs.lon));
  const checkText = (field: string, line: number, value: string | undefined): void => {
    if (value !== undefined && hasTabOrNewline(value)) tabs.add(fileName, sheet.name, field, line, shownText(value));
  };
  const varState: VarState[] = cols.variables.map((v) => {
    const d = readDecision(sin.nerc, v.index, v.p01);
    checkText(v.header, sheet.headerLine, v.name);
    checkText(v.header, sheet.headerLine, v.unit);
    return { v, type: d.type, unit: unitPickFor(v.unit, d), written: false };
  });
  const pressure = cols.pressure;
  if (pressure) checkText(pressure.header, sheet.headerLine, pressure.unit);
  let pressureWritten = false;

  const codeColumn = specs.sampleId !== undefined;
  const depthIds = !codeColumn && sin.profile?.depthIds === true;
  const ignoreCast = sin.profile?.ignoreCast === true;
  // a row with none of these filled is an empty line, not a level
  const dataColumns = [specs.station, specs.sampleId, cols.depthPlain, cols.depthMin, cols.depthMax, cols.pressure, cols.seafloor, ...cols.variables].flatMap((c) => (c === undefined ? [] : [c.index]));
  const sheetUnmatched = new Set<string>();

  // a sheet with no station column and the user's tick: each distinct position is a station, its text `<latitude>_<longitude>` as the two numbers are written in the sheet
  const positionStation = specs.station === undefined && sin.profile?.positionStation === true;
  const positionStations = new Set<string>();
  // One coordinate of the position-station text: the written digits WITH the sign the reader gave the value (a hemisphere column makes an unsigned 70.1 into -70.1,
  // and the south and the north of one position must not become the same station)
  const positionPart = (raw: RawCell | undefined, value: number): string => {
    const text = sourceNumberText(raw, dc, value) ?? (value < 0 ? (() => { const plain = sourceNumberText(raw, dc, -value); return plain === undefined ? undefined : `-${plain}`; })() : undefined);
    if (text !== undefined) return text;
    const written = String(raw ?? '').trim();
    return value < 0 && !/^[-−–]|[SW]/i.test(written) ? `-${written}` : written;
  };
  const stationOf = (row: RawRow, m: ReturnType<typeof parse>): string | undefined => {
    if (m.station !== undefined || !positionStation) return m.station;
    if (m.lat === undefined || m.lon === undefined || specs.lat === undefined || specs.lon === undefined) return undefined;
    return `${positionPart(row.cells[specs.lat.index], m.lat)}_${positionPart(row.cells[specs.lon.index], m.lon)}`;
  };
  // the dates of each station's rows, read BEFORE the rows are given their IDs: a station that was visited on more than one date puts the date into the IDs that are made of the depth
  // (the same depth of two visits is not one level). The value comes from the data, never from the order of the rows.
  const datesOf = new Map<string, Set<string>>();
  {
    const scan = metaParser(file, sheet, specs, new Collector(fileName), { whenUtc: isUtcBySource(file, specs.when?.header), ...(sin.dayMonthOrder === undefined ? {} : { dayMonthOrder: sin.dayMonthOrder }), ...(sin.yyOrder === undefined ? {} : { yyOrder: sin.yyOrder }) });
    for (const row of sheet.rows) {
      const m = scan(row);
      const st = stationOf(row, m);
      if (st === undefined || m.datetime === undefined) continue;
      const cr = (m.cruise ?? sin.cruise?.trim()) || undefined;
      const k = stationEventId(cr, st);
      let set = datesOf.get(k);
      if (!set) datesOf.set(k, (set = new Set()));
      set.add(m.datetime.iso.slice(0, 10));
    }
  }

  /** A number cell as the text to write; text and NA are reported like any number cell and write nothing. */
  const numberText = (raw: RawCell | undefined, header: string, line: number): string | undefined => {
    const cell = raw ?? null;
    const p = parseNumber(cell, dc);
    if (p.status === 'missing') return undefined;
    if (p.status === 'na-variant') {
      collector.add('ROW-NA-VARIANT', sheet.name, header, line, p.token);
      return undefined;
    }
    if (p.status === 'non-numeric') {
      collector.add('ROW-NON-NUMERIC', sheet.name, header, line, p.token);
      return undefined;
    }
    return valueText(cell, dc);
  };

  const ragged = raggedLines(file, sheet.name);
  // the rows held back as summary rows, read before any row is written: the person's answer holds for their number
  const summaryHold = (() => {
    const held = new Map<number, string>();
    const scan = metaParser(file, sheet, specs, new Collector(fileName), { whenUtc: isUtcBySource(file, specs.when?.header), ...(sin.dayMonthOrder === undefined ? {} : { dayMonthOrder: sin.dayMonthOrder }), ...(sin.yyOrder === undefined ? {} : { yyOrder: sin.yyOrder }) });
    for (const row of sheet.rows) {
      if (ragged.has(row.line)) continue;
      const m = scan(row);
      // conservative, as on a biology sheet: only the exact word as the WHOLE station or code cell
      const label = [m.sampleId, stationOf(row, m)].find((v) => v !== undefined && SUMMARY_LABEL.test(v)) ?? statRows.skipped.get(row.line);
      if (label !== undefined) held.set(row.line, label);
    }
    return summaryHoldOf(sin, held);
  })();
  for (const row of sheet.rows) {
    if (ragged.has(row.line)) {
      fate.row(row.line, 'ragged');
      continue;
    }
    const m = parse(row);
    const stationText = stationOf(row, m);
    if (summaryHold.held.has(row.line)) summaries.add(fileName, sheet.name, 'station', row.line, summaryHold.held.get(row.line));
    if (summaryHold.out(row.line)) {
      fate.row(row.line, summaryHold.answer === undefined ? 'summary-undecided' : 'summary-row');
      continue;
    }
    const keptLabel = statRows.kept.get(row.line);
    if (keptLabel !== undefined) keptStats.add(fileName, sheet.name, 'station', row.line, keptLabel);
    if (!dataColumns.some((i) => !isBlankCell(row.cells[i] ?? null))) {
      fate.row(row.line, 'nothing-to-record');
      continue;
    }
    if (stationText === undefined) {
      noStation.add(fileName, sheet.name, specs.station?.header ?? '', row.line);
      fate.row(row.line, 'no-station');
      continue;
    }
    const cruiseText = m.cruise ?? sin.cruise?.trim();
    const cruise = cruiseText === '' ? undefined : cruiseText;
    if (specs.station) checkText(specs.station.header, row.line, stationText);
    if (specs.cruise && m.cruise !== undefined) checkText(specs.cruise.header, row.line, m.cruise);
    stationRows.push(stationRowOf(fileName, sheet.name, row.line, m, stationText, cruise));
    const stationId = stationEventId(cruise, stationText);
    if (positionStation && specs.station === undefined) positionStations.add(stationId);
    // the level's own code: the code column, or (only with the user's approval, and only without a code column) the depth in the sediment as written with its unit, else the depth as
    // written, else the pressure as written with "dbar"
    // read before the ID is made, so a refused sediment depth (an exponent) is said even when its row gets no ID
    const sf = seafloorOf.read(row);
    const vertical = codeColumn || !depthIds ? undefined : verticalOf(row, cols, dc);
    // the unit is part of the ID ("2m", "2dbar", "5cmbsf"): a depth-made code never equals a numeric sample code ("2") of a station prefixed with the same station
    // a station that was visited on more than one date: the date of the row is part of a depth-made ID (`<station>:<YYYY-MM-DD>:<depth>m`); a row with no date there has no ID
    const idDate = vertical !== undefined && (datesOf.get(stationId)?.size ?? 0) > 1 ? (m.datetime?.iso.slice(0, 10) ?? null) : undefined;
    const code = codeColumn ? m.sampleId : vertical === undefined || idDate === null ? undefined : `${idDate === undefined ? '' : `${idDate}:`}${vertical.text}${vertical.suffix}`;
    const via: LevelVia = codeColumn ? 'code' : (vertical?.via ?? 'depth');
    if (code === undefined) {
      noCode.add(fileName, sheet.name, specs.sampleId?.header ?? '', row.line);
      fate.row(row.line, 'no-code');
      continue;
    }
    if (specs.sampleId) checkText(specs.sampleId.header, row.line, code);
    const id = stationPrefixedId(stationId, code);
    // the key of the duplicate check: a depth or pressure by its number (10 and 10.0 are the same), a code as written; a code "10" and a depth 10 are the same key, as they are the same ID
    const key = vertical === undefined ? id : stationPrefixedId(stationId, `${idDate === undefined || idDate === null ? '' : `${idDate}:`}${vertical.value}${vertical.suffix}`);
    const source: SourceRef = { file: fileName, sheet: sheet.name, line: row.line };

    // the same ID twice (two rows of one station with the same code, depth or pressure: repeated casts), or an ID a sample already has
    const earlierLevel = ctx.levels.get(key);
    const earlierSample = ctx.samples.get(key) ?? ctx.samples.get(id);
    if (earlierLevel || earlierSample) {
      let d = ctx.levelDups.get(key);
      if (!d) {
        ctx.levelDups.set(key, (d = { id: earlierLevel?.id ?? id, rows: [] }));
        if (earlierLevel) d.rows.push({ file: earlierLevel.file, sheet: earlierLevel.sheet, line: earlierLevel.line, via: earlierLevel.via });
        if (earlierSample) for (const l of earlierSample.lines) d.rows.push({ file: earlierSample.source.file, sheet: earlierSample.source.sheet, line: l, via: 'sample' });
      }
      d.rows.push({ file: fileName, sheet: sheet.name, line: row.line, via });
      fate.row(row.line, 'duplicate-level');
      continue;
    }
    const info: LevelInfo = { id, via, file: fileName, sheet: sheet.name, line: row.line };
    ctx.levels.set(key, info);
    ctx.levelById.set(id, info);

    // the station match: EXACT, on the trimmed station text and the cruise when there is one; with the user's tick for this sheet (never otherwise), also by the station text without its
    // cast suffix, when exactly one biology station has that base
    let bioId: string | undefined;
    let matchVia: 'exact' | 'cast' = 'exact';
    if (ctx.bioStations.has(stationId)) bioId = stationId;
    else if (ignoreCast) {
      const same = ctx.bioByBase.get(baseKey(cruise, stationText));
      if (same !== undefined && same.length === 1) {
        bioId = same[0];
        matchVia = 'cast';
      }
    }
    if (bioId !== undefined) {
      ctx.matched.add(stationId);
      if (!ctx.matchedAt.has(stationId)) ctx.matchedAt.set(stationId, { bio: bioId, via: matchVia, file: fileName, sheet: sheet.name });
    } else {
      ctx.unmatched.add(stationId);
      sheetUnmatched.add(stationId);
    }

    const depth = depthOf(row);
    if (sf !== undefined && depth.min === undefined && depth.max === undefined) noSiteDepth.add(fileName, sheet.name, cols.seafloor?.header ?? '', row.line);
    const date = m.datetime;
    // a level matched by the cast-free base sits under the BIOLOGY station (its own ID keeps the cast: two casts of one station stay two sets of levels)
    const parentBio = matchVia === 'cast' && bioId !== undefined ? ctx.bioStationInfo.get(bioId) : undefined;
    const site: SampleSite = { id, code, eventType: 'profile level', stationCode: parentBio?.code ?? stationText, source };
    const parentCruise = parentBio === undefined ? cruise : parentBio.cruise;
    if (parentCruise !== undefined) site.cruiseCode = parentCruise;
    if (date) site.date = date;
    if (m.lat !== undefined && m.lon !== undefined) {
      site.lat = m.lat;
      site.lon = m.lon;
      if (m.latDecimals !== undefined) site.latDecimals = m.latDecimals;
      if (m.lonDecimals !== undefined) site.lonDecimals = m.lonDecimals;
      const latText = specs.lat ? sourceNumberText(row.cells[specs.lat.index], dc, m.lat) : undefined;
      const lonText = specs.lon ? sourceNumberText(row.cells[specs.lon.index], dc, m.lon) : undefined;
      if (latText !== undefined) site.latText = latText;
      if (lonText !== undefined) site.lonText = lonText;
    }
    if (depth.min !== undefined) site.depthMin = depth.min;
    if (depth.max !== undefined) site.depthMax = depth.max;
    if (depth.decimals !== undefined) site.depthDecimals = depth.decimals;
    if (depth.minText !== undefined) site.depthMinText = depth.minText;
    if (depth.maxText !== undefined) site.depthMaxText = depth.maxText;
    if (depth.verbatim !== undefined) site.depthVerbatim = depth.verbatim;
    if (sf !== undefined) site.distanceText = sf.text;
    ctx.sites.push(site);
    // the first position of a matched station, for the distance check
    const at = ctx.matchedAt.get(stationId);
    if (at !== undefined && at.lat === undefined && site.lat !== undefined && site.lon !== undefined) {
      at.lat = site.lat;
      at.lon = site.lon;
    }

    // eMoF rows of THIS level event (never of a sample): the measured variables, then the pressure
    for (const st of varState) {
      const written = numberText(row.cells[st.v.index], st.v.header, row.line);
      if (written === undefined) continue;
      st.written = true;
      ctx.measurements.push(fate.from({
        target: { kind: 'event', id },
        role: 'variable',
        measurementType: measurementTypeText(st.type, st.v.name),
        ...(st.type ? { measurementTypeId: st.type.id } : {}),
        measurementValue: written,
        ...(st.v.unit === undefined ? (st.unit ? { measurementUnit: 'Dimensionless' } : {}) : { measurementUnit: st.v.unit }),
        ...(st.unit ? { measurementUnitId: st.unit.id } : {}),
        source: { ...source, column: st.v.header },
      }, st.v.index));
    }
    if (pressure) {
      const written = numberText(row.cells[pressure.index], pressure.header, row.line);
      if (written !== undefined) {
        pressureWritten = true;
        ctx.measurements.push(fate.from({
          target: { kind: 'event', id },
          role: 'pressure',
          measurementType: PRESSURE.type.label,
          measurementTypeId: PRESSURE.type.uri,
          measurementValue: written,
          ...(pressure.unit === undefined ? {} : { measurementUnit: pressure.unit }),
          ...(isDecibar(pressure.unit) ? { measurementUnitId: PRESSURE.unit.uri } : {}),
          source: { ...source, column: pressure.header },
        }, pressure.index));
      }
    }
  }

  ctx.ledger.push(
    buildSheetLedger({
      file: fileName,
      sheet,
      kind: 'profile',
      inputIndex: ctx.inputIndexOf(sin),
      mapping: sin.mapping,
      decimalComma: dc,
      fate,
      eventColumns: [...readColumns(sin, cols, specs)],
      ...(sheet.pivot === undefined ? {} : { pivot: sheet.pivot }),
      taxonColumns: [],
      occurrenceColumns: [],
      measurementColumns: [...cols.variables.map((v) => v.index), ...(pressure === undefined ? [] : [pressure.index])],
      hasTaxa: false,
      occurrences: [],
      measurements: ctx.measurements.slice(measurementsBefore),
      levelLines: new Set(ctx.sites.slice(levelsBefore).flatMap((x) => (x.source === undefined ? [] : [x.source.line]))),
    }),
  );
  pushAll(ctx.findings, seafloorOf.findings());
  // the station checks of /check on the input rows: the output has no station name to compare (the station is a parent event)
  ctx.stationSheets.push({ file: fileName, sheet: sheet.name, rows: stationRows });
  for (const e of noSiteDepth.entries()) ctx.findings.push(makeConvertFinding('CONV-SEAFLOOR-NO-SITE-DEPTH', { file: e.file, sheet: e.sheet, field: e.field, lines: e.lines, params: { count: e.lines.length } }));
  if (positionStations.size > 0) ctx.findings.push(makeConvertFinding('CONV-STATION-FROM-POSITION', { ...base, value: [...positionStations][0], params: { count: positionStations.size } }));
  // a sheet marked as a profile file that gave no level at all: said plainly (a description of columns, a sheet with no station and no tick, an empty sheet)
  if (ctx.sites.length === levelsBefore) ctx.findings.push(makeConvertFinding('CONV-PROFILE-NOTHING-READ', { ...base, params: { rows: sheet.rows.length } }));
  // a pressure that was written with no unit: said, by column (a unit that is stated but is not decibars is said by CONV-UNIT-NO-P06 below)
  if (pressureWritten && pressure && pressure.unit === undefined) ctx.findings.push(makeConvertFinding('CONV-PROFILE-PRESSURE-NO-UNIT', { ...base, field: pressure.header, params: { column: stripTypeSuffix(pressure.header) } }));
  // the pressure's unit has an identifier only when it is decibars: any other unit is written as given, and said
  pushAll(ctx.findings, reportVariables(varState, base, pressureWritten && pressure?.unit !== undefined && !isDecibar(pressure.unit) ? [pressure.unit] : [], ctx.nercStats));
  for (const e of noStation.entries()) ctx.findings.push(makeConvertFinding('CONV-PROFILE-NO-STATION', { file: e.file, sheet: e.sheet, lines: e.lines, params: { count: e.lines.length, column: e.field === '' ? 'none' : e.field } }));
  for (const e of noCode.entries()) {
    ctx.findings.push(makeConvertFinding('CONV-SAMPLE-CODE-MISSING', { file: e.file, sheet: e.sheet, lines: e.lines, params: { count: e.lines.length, column: e.field === '' ? 'none' : e.field, profile: 'yes' } }));
  }
  for (const e of tabs.entries()) ctx.findings.push(makeConvertFinding('CONV-TAB-IN-VALUE', { file: e.file, sheet: e.sheet, field: e.field, lines: e.lines, value: e.examples[0] ?? '', params: { count: e.lines.length } }));
  ctx.findings.push(...summaryFindings(summaries.entries(), summaryHold));
  for (const e of keptStats.entries()) ctx.findings.push(makeConvertFinding('CONV-SUMMARY-ROW-KEPT', { file: e.file, sheet: e.sheet, lines: e.lines, value: e.examples.join(', '), params: { count: e.lines.length } }));
  if (sheetUnmatched.size > 0) {
    const names = [...sheetUnmatched];
    ctx.findings.push(makeConvertFinding('CONV-PROFILE-STATION-UNMATCHED', { ...base, value: names[0], params: { count: names.length, names: names.join(', ') } }));
  }
  // every column of the sheet that has a meaning this conversion does not read as a profile (a taxon or quantity column, a second pressure): said, nothing is dropped silently
  const unexported = unreadColumns(sin, cols, specs);
  if (unexported.length > 0) ctx.findings.push(makeConvertFinding('CONV-COLUMN-NOT-EXPORTED', { ...base, params: { count: unexported.length, columns: unexported.join(', ') } }));
  const sheetOfIgnored = sin.file.sheets.find((s) => s.name === sin.sheet);
  const ignored = ignoredColumns(sin, cols, specs, unexported, false, sheetOfIgnored === undefined ? [] : vetoedColumns(sin.file, sheetOfIgnored, sin.mapping, sin.handSet).map((v) => v.header.trim()));
  if (ignored.chosen !== undefined) ctx.findings.push(makeConvertFinding('CONV-COLUMN-IGNORED', { ...base, params: ignored.chosen }));
  if (ignored.proposed !== undefined) ctx.findings.push(makeConvertFinding('CONV-COLUMN-IGNORED-PROPOSED', { ...base, params: ignored.proposed }));
  pushAll(ctx.findings, dateOrder.trim(collector.findings()));
}

/* ---------- the conversion ---------- */

/**
 * The headers of a sheet in the long environmental layout (CONV-LONG-UNSUPPORTED): an explicit parameter column AND an explicit value column (the lists of core/convert/pivot.ts), and, in the
 * converter's own reading (the confirmed mapping), no taxon column and no quantity column. A long biology sheet (taxon + count) is not this. Never the /check LayoutPlan.long heuristic.
 * A long sheet that the reader of pivot.ts can read has been replaced by its pivot before it gets here (the worker does it when the file is read); what reaches this function is a long sheet
 * that was NOT read: fewer than two parameters, too many parameter and unit pairs, or a mapping that differs from the proposal.
 */
function longEnvironmentalHeaders(sin: ConvertSheetInput, header: readonly string[]): { parameter: string; value: string; reason?: { reason: string; count: number } } | undefined {
  const read = sin.file.sheets.find((x) => x.name === sin.sheet);
  if (read?.pivot !== undefined || read?.turn !== undefined) return undefined;
  const long = longColumnsOf(header);
  if (long === undefined) return undefined;
  const { parameterAt, valueAt } = long;
  const cols = colsOf(sin.mapping, header);
  // the proposer reads the explicit "value" column of such a sheet as a species column (a number under a header): that reading is the very thing this finding refuses, so it does not count as a taxon
  const own = (c: Spec): boolean => c.index === valueAt || c.index === parameterAt || c.index === long.unitAt;
  if (cols.taxonHeaders.some((c) => !own(c)) || (cols.taxonCell !== undefined && !own(cols.taxonCell)) || cols.quantity !== undefined) return undefined;
  // a measured variable in any other column: a wide sheet whose "Parameter" / "Result" columns are something else (cruise names, QC text)
  if (sin.mapping.columns.some((c) => c.role.kind === 'variable' && c.index !== valueAt && c.index !== parameterAt)) return undefined;
  // the page can unblock the sheet: a parameter or value column the user mapped to anything but the proposed role (for example "ignore") is theirs, not a long layout
  const sheet = sin.file.sheets.find((x) => x.name === sin.sheet);
  if (sheet === undefined) return undefined;
  const proposed = proposeConvertMapping(sheet, { decimalComma: sin.file.decimalComma, date1904: sin.file.date1904 });
  for (const at of [parameterAt, valueAt]) {
    const now = sin.mapping.columns.find((c) => c.index === at)?.role;
    const was = proposed.columns.find((c) => c.index === at)?.role;
    if (now === undefined || was === undefined) return undefined;
    // an unconfirmed taxon candidate is sent by the page as "ignore": that is the proposal, not an edit. Otherwise only the kind (and the taxon "header" flag) is compared.
    if (sin.unconfirmedTaxa?.includes(at) === true && was.kind === 'taxon' && was.header === true) continue;
    if (now.kind !== was.kind || (now.kind === 'taxon' && was.kind === 'taxon' && (now.header === true) !== (was.header === true))) return undefined;
  }
  const reason = longReasonOf(sheet, long, raggedLines(sin.file, sin.sheet));
  return { parameter: header[parameterAt].trim(), value: header[valueAt].trim(), ...(reason === undefined ? {} : { reason }) };
}

/**
 * A column the person named as part of the sample key has a role: its own where it has one, else "keyPart" (never `ignore`), so that every check that reads the roles to find out which
 * columns say which sample a row is of (the repeated totals, the copies, the statistic rows) sees it. Only a column the person picked is touched; a profile sheet takes no key.
 */
function withKeyParts(sin: ConvertSheetInput): ConvertSheetInput {
  const cols = sin.profile !== undefined ? [] : keyColumns(sin.sampleKey);
  if (cols.length === 0 || !sin.mapping.columns.some((c) => cols.includes(c.index) && c.role.kind === 'ignore')) return sin;
  return { ...sin, mapping: { ...sin.mapping, columns: sin.mapping.columns.map((c) => (cols.includes(c.index) && c.role.kind === 'ignore' ? { ...c, role: { kind: 'keyPart' as const } } : c)) } };
}

/**
 * The conversion. A sample without a date blocks (CONV-EVENT-DATE-MISSING); when the person has answered "leave these samples out and list them" for the blank date cells of a sheet, for the number
 * of rows it was given for, the conversion is made again with those lines skipped (pass 2: they are in the not-written list with the reason `no-event-date`).
 */
export function convert(input: ConvertInput): ConvertResult {
  // the sheets are read with the answers as given; the tally of text cells does not depend on them, so an answer whose count no longer holds is found afterwards and only then the sheets are read again without it
  const first = convertPass(input, new Map());
  const skip = new Map<number, ReadonlySet<number>>();
  for (const u of first.undated) {
    const sin = input.sheets[u.inputIndex] as ConvertSheetInput | undefined;
    if (sin === undefined || u.how !== 'blank-cells' || u.pivoted || u.turned) continue;
    const sourceRows = first.ledger.find((l) => l.inputIndex === u.inputIndex && l.kind !== 'description' && l.sheet === sin.sheet)?.rows.source ?? -1;
    if (leaveOutHolds(sin, 'no-event-date', u.lines.length, sourceRows) !== undefined) skip.set(u.inputIndex, new Set(u.lines));
  }
  // (rows left out for want of a date take their text cells with them: the totals are those of the reading that has the rows left out)
  let current: ConvertInput = input;
  let chosen = first;
  if (skip.size > 0) chosen = convertPass(current, skip);
  const holding: ConvertInput = { ...input, sheets: input.sheets.map((sin, i) => countTextsHolding(sin, chosen.textTotals.get(i))) };
  if (!holding.sheets.every((sin, i) => allHold(input.sheets[i], sin) && sin.countTextsStale === undefined)) {
    current = holding;
    chosen = convertPass(current, skip);
  }
  const { undated: _undated, textTotals: _totals, ...result } = chosen;
  return applyDwcTerms(current, result);
}

function convertPass(rawInputGiven: ConvertInput, undatedLeftOut: ReadonlyMap<number, ReadonlySet<number>>): ConvertResult & { undated: UndatedSheet[]; textTotals: ReadonlyMap<number, CountTextTally> } {
  // the text cells of the count columns, by sheet (the position in the input): what an answer about a text is judged against
  passCounter.count++;
  const textTotals = new Map<number, CountTextTally>();
  // -99, -999 and -9999 in a numeric column: the question (blocks) or, once answered, the cells left empty before anything is read (core/convert/missingCode.ts)
  const missingFindings: Finding[] = [];
  const missingCoded = new Map<number, CodedCell[]>();
  const rawInput: ConvertInput = {
    ...rawInputGiven,
    sheets: rawInputGiven.sheets.map((given, i) => {
      const m = applyMissingCodes(withKeyParts(given));
      missingFindings.push(...m.findings);
      if (m.coded.length > 0) missingCoded.set(i, m.coded);
      return m.sin;
    }),
  };
  // a sheet in the long environmental layout is not read at all: nothing of it is written, and the finding blocks the export
  const longFindings: Finding[] = [...missingFindings];
  const ledger: SheetLedger[] = [];
  const keyReports: SheetKeyReport[] = [];
  const emofInputs: ConvertSheetInput[] = [];
  const input: ConvertInput = {
    ...rawInput,
    sheets: rawInput.sheets.filter((sin) => {
      // an eMoF long sheet (measurementValue named by the author) is read after the biology sheets, onto what they wrote (emofSheet.ts)
      if (isEmofSheet(sin)) {
        emofInputs.push(sin);
        return false;
      }
      const header = sin.file.sheets.find((x) => x.name === sin.sheet)?.header;
      const long = header === undefined ? undefined : longEnvironmentalHeaders(sin, header);
      if (long === undefined) {
        // a table that looks turned (species or variables in rows) is not read as it stands unless the user says so; not a profile sheet, not a pivot (transposedSheetReason)
        const sheet = sin.file.sheets.find((x) => x.name === sin.sheet);
        const turned = sheet === undefined || sin.profile !== undefined || sin.readAsTable === true || sheet.turn !== undefined ? undefined : transposedSheetReason(sheet, sin.file, sin.mapping.columns);
        if (turned !== undefined) {
          longFindings.push(makeConvertFinding('CONV-SHEET-TRANSPOSED', { file: sin.file.fileName, sheet: sin.sheet, params: { reason: turned } }));
          if (sheet !== undefined) ledger.push(notReadLedger(sin.file.fileName, sheet, rawInput.sheets.indexOf(sin)));
          return false;
        }
        // a row of units under the header that the parser could not fold (an unknown word or text under some of the units; the very row /check refuses as a header over several rows) is said as what it is, not read as a data row (CONV-TEXT-IN-TAXON-CELL lists)
        const unitsRow = sheet === undefined || sin.profile !== undefined || sin.readAsTable === true || sheet.pivot !== undefined || sheet.turn !== undefined ? undefined : firstRowIsUnits(sheet, sin.file.decimalComma);
        if (unitsRow === undefined) return true;
        longFindings.push(makeConvertFinding('CONV-SHEET-UNITS-ROW', { file: sin.file.fileName, sheet: sin.sheet, lines: [unitsRow.line], params: { line: unitsRow.line } }));
        if (sheet !== undefined) ledger.push(notReadLedger(sin.file.fileName, sheet, rawInput.sheets.indexOf(sin)));
        return false;
      }
      const longSheet = sin.file.sheets.find((x) => x.name === sin.sheet);
      if (longSheet !== undefined) ledger.push(notReadLedger(sin.file.fileName, longSheet, rawInput.sheets.indexOf(sin)));
      longFindings.push(makeConvertFinding('CONV-LONG-UNSUPPORTED', { file: sin.file.fileName, sheet: sin.sheet, params: { parameterColumn: long.parameter, valueColumn: long.value, ...(long.reason === undefined ? {} : { reason: long.reason.reason, count: long.reason.count, ...(long.reason.reason === 'too-many' ? { max: MAX_PAIRS } : {}) }) } }));
      return false;
    }),
  };
  const opts = input.options ?? {};
  const fullList = opts.fullList === true;
  const findings: Finding[] = [...longFindings];
  const occurrences: OccRec[] = [];
  const measurements: MofIntent[] = [];
  // paragraphs of the EML methods generated from the declarations (an abundance class scale)
  const methodSteps: string[] = [];
  const samples = new Map<string, SampleAcc>();
  const stationSheets: StationSheet[] = [];
  const dups = new Map<string, Places>(); // repeated eventIDs
  const firstOcc = new Map<string, { file: string; sheet: string; line: number }>();
  const repeatedOcc = new Map<string, Places>(); // repeated occurrenceIDs
  // the lines of a sheet in a group whose total is repeated on its size classes (CONV-QUANTITY-REPEATED says it; the advice for a plain duplicate would mislead there), by file and sheet
  const repeatedAffected = new Map<string, Set<number>>();
  // the lines of rows with the same quantity above 1 in one sample and taxon (CONV-QUANTITY-SAME-IN-SAMPLE says it; the advice to tell the rows apart would count each of them), by file and sheet
  const sameValueLines = new Map<string, Set<number>>();
  // the lines of the leave-one-out finding (a key column that tells the rows of one sample apart): the advice to make a column a replicate would split every sample, so it is not given there
  const separatedLines = new Map<string, Set<number>>();
  // the lines of identical rows with a count of 1 (CONV-ROW-COPIES-SPECIMENS says it; the duplicate-identifier advice must not tell the rows apart as if they were certainly separate animals)
  const copyLikeLines = new Map<string, Set<number>>();
  // where each occurrence stands, for the findings about one taxon written twice in a sample: the column (wide) or the line (long)
  const refOf = new Map<OccRec, string>();
  const stats = { zerosSkipped: 0, naSkipped: 0, blankKept: 0, textCells: 0, present: 0, absent: 0 };
  // measured variables: the columns written, and the identifiers that were written for them (never a name or a label)
  const nercStats = { columns: 0, typeIds: 0, unitIds: 0, nvsIds: 0 };
  let sheetKeyN = 0;
  // a sheet with a taxon and a count column whose quantity kind is not declared yet (CONV-QUANTITY-UNDECLARED says so): its missing occurrences are no "environment-only upload"
  let taxaWaitForQuantity = false;
  // a long sheet whose quantity column is blank in every one of its taxon rows (CONV-NO-OCCURRENCES then names the column instead of asking for a taxon sheet)
  const emptyQuantity: { file: string; sheet: string; column: string; rows: number }[] = [];
  // CONV-ENV-ONLY-SHEET already said that no occurrence can come out of such a sheet; sheets that are not that kind keep their own say (a species sheet of zeros next to one
  // has its own CONV-NO-OCCURRENCES text), so the two are counted
  let envOnlySheets = 0;
  let otherSheets = 0;

  // The findings the PARSER raised for the files these sheets come from (/check puts them in its report; the converter must too): a ragged row (an extra or a missing field: the
  // values of that row are shifted against the header, so the finding stops the export, and ROW-RAGGED names the lines), an encoding that was guessed, a decimal comma, a 1904 workbook.
  // A finding that names a sheet is kept only for a sheet that is converted; one that names none (the whole file) is kept once per file.
  {
    const used = new Map<ParsedFile, Set<string>>();
    for (const sin of rawInput.sheets) (used.get(sin.file) ?? used.set(sin.file, new Set()).get(sin.file)!).add(sin.sheet);
    for (const [file, sheets] of used) for (const f of file.findings) if (f.sheet === undefined || sheets.has(f.sheet)) findings.push(f);
    // the file of a description sheet that a confirmed join took into its results sheet is still a file of this run (a finding already pushed through the results sheet's file is not pushed again)
    for (const sin of rawInput.sheets) {
      const d = sin.sampleJoin?.description;
      if (d !== undefined) for (const f of d.file.findings) if ((f.sheet === undefined || f.sheet === d.sheet.name) && !findings.includes(f)) findings.push(f);
    }
  }
  // a column the header does not name (IN-HEADER-SHORT) must not give its internal name ("Column 7") to a variable or a taxon of the archive
  for (const sin of input.sheets) {
    const from = sin.file.sheets.find((x) => x.name === sin.sheet)?.unnamedFrom;
    if (from === undefined) continue;
    for (const c of sin.mapping.columns) {
      if (c.index < from || (sin.sampleJoin !== undefined && c.index >= sin.sampleJoin.results.width)) continue;
      const unnamedVariable = c.role.kind === 'variable' && /^column \d+$/i.test(c.role.variable.trim());
      const taxonHeader = c.role.kind === 'taxon' && c.role.header === true;
      if (unnamedVariable || taxonHeader) findings.push(makeConvertFinding('CONV-COLUMN-UNNAMED', { file: sin.file.fileName, sheet: sin.sheet, field: c.header }));
    }
  }

  // a long environmental sheet that was read as one row per sample (pivot.ts): how it was read, and what it could not read (blocking)
  const pivoted: { file: string; sheet: RawSheet }[] = [];
  for (const sin of input.sheets) {
    const sh = sin.file.sheets.find((x) => x.name === sin.sheet);
    if (sh?.pivot === undefined) continue;
    pivoted.push({ file: sin.file.fileName, sheet: sh });
    pushAll(findings, pivotNoteFindings(sin.file.fileName, sh.name, sh.pivot));
    pushAll(findings, pivotBlockFindings(sin.file.fileName, sh.name, sh.pivot));
  }

  // a sheet turned on the person's declaration (turn.ts): what it could not turn (blocking) and that it was turned
  const turnedSheets: { file: string; sheet: RawSheet }[] = [];
  for (const sin of input.sheets) {
    const sh = sin.file.sheets.find((x) => x.name === sin.sheet);
    if (sh?.turn === undefined) continue;
    turnedSheets.push({ file: sin.file.fileName, sheet: sh });
    pushAll(findings, turnFindings(sin.file.fileName, sh));
  }

  // a taxon, quantity, date, latitude or longitude the converter proposed and the file does not state by name: said once per sheet, to be accepted; nothing is re-roled (roleUnconfirmed.ts)
  for (const sin of input.sheets) {
    const sh = sin.file.sheets.find((x) => x.name === sin.sheet);
    if (sh === undefined) continue;
    const listed = unconfirmedRoles(sin.file, sh, sin.mapping, sin.handSet, sin.dayMonthOrder, sin.yyOrder);
    if (listed.length > 0) findings.push(makeConvertFinding('CONV-ROLE-UNCONFIRMED', { file: sin.file.fileName, sheet: sin.sheet, params: roleUnconfirmedParams(listed) }));
    // a year beside the date and a running number were not read as measurements (the overlay's value vetoes): said by name with the reason, once per sheet and reason; the page gives the role back
    const vetoed = vetoedColumns(sin.file, sh, sin.mapping, sin.handSet);
    for (const [reason, rule] of [['year', 'CONV-COLUMN-YEAR-IGNORED'], ['number', 'CONV-COLUMN-NUMBER-IGNORED']] as const) {
      const these = vetoed.filter((v) => v.reason === reason);
      if (these.length > 0) findings.push(makeConvertFinding(rule, { file: sin.file.fileName, sheet: sin.sheet, params: vetoedParams(these) }));
    }
  }

  const splits = listSplits(input);
  const undecided = splits.filter((s) => s.needsDecision && !s.approved);
  if (undecided.length > 0) {
    const first = input.sheets[0];
    findings.push(
      makeConvertFinding('CONV-SPLIT-UNDECIDED', {
        file: first?.file.fileName ?? '',
        sheet: first?.sheet ?? '',
        value: undecided[0].verbatim,
        params: { count: undecided.length },
      }),
    );
  }
  const splitOf = (verbatim: string): TaxonSplit => approvedSplit(input.approvedSplits, verbatim) ?? splitTaxon(verbatim);

  for (const sin of input.sheets) {
    // a profile sheet (stage 6) is read AFTER the biology sheets: matching its stations needs theirs (readProfileSheet)
    if (sin.profile !== undefined) continue;
    const file = sin.file;
    const sheet: RawSheet | undefined = file.sheets.find((x) => x.name === sin.sheet);
    if (!sheet) continue;
    const fileName = file.fileName;
    const sheetKey = `${fileName}\u0000${sheet.name}\u0000${sheetKeyN++}`;
    const occurrencesBefore = occurrences.length;
    const measurementsBefore = measurements.length;
    const dc = file.decimalComma;
    const cols = demoteOccurrenceVars(colsOf(sin.mapping, sheet.header), sin);
    const collector = new Collector(fileName);
    const specs = specsOf(sin.mapping);
    const parse = metaParser(file, sheet, specs, collector, { whenUtc: isUtcBySource(file, specs.when?.header), ...(sin.dayMonthOrder === undefined ? {} : { dayMonthOrder: sin.dayMonthOrder }), ...(sin.yyOrder === undefined ? {} : { yyOrder: sin.yyOrder }) });
    const base = { file: fileName, sheet: sheet.name };
    // where each row and cell of this sheet went, for the ledger (ledger.ts): written beside the `continue`s below, never read by the conversion itself
    const fate = new FateLog(sheet.rows.length);
    let rowPos = -1;
    // the lines of samples without a date that the person left out (pass 2 of convert())
    const noDateLeftOut = undatedLeftOut.get(rawInput.sheets.indexOf(sin));
    // the sample key the person picked (sampleKey.ts): the sample code of a row is made of it, and the guesses about visits and the station prefix are not applied to it
    const pickedKey = sin.profile === undefined && keyColumns(sin.sampleKey).length > 0 ? sin.sampleKey : undefined;
    const readKey =
      pickedKey === undefined
        ? undefined
        : keyReader(pickedKey, { prefix: keyPrefixOf(pickedKey, file.kind, fileName, sheet.name), sheet, decimalComma: dc, date1904: file.date1904, roleOf: (i) => sin.mapping.columns.find((c) => c.index === i)?.role.kind ?? 'ignore', ...(sin.dayMonthOrder === undefined ? {} : { dayMonthOrder: sin.dayMonthOrder }), ...(sin.yyOrder === undefined ? {} : { yyOrder: sin.yyOrder }) });
    const keyBlank = new Lines();
    const keyTooLong = new Lines();
    // every ID written for a sheet with a picked key is held to the limit of the archive (sample, replicate and occurrence); the longest is named
    let longestId = '';
    const noteId = (id: string, line: number): void => {
      if (pickedKey === undefined || id.length <= MAX_EVENT_ID) return;
      keyTooLong.add(fileName, sheet.name, '', line);
      if (id.length > longestId.length) longestId = id;
    };

    // the names of the wide taxon columns: the header without its unit, or the long name of a PANGAEA parameter (core/convert/headers.ts)
    const taxonNames = sin.shape === 'wide' ? taxonColumnNames(file, sheet, cols.taxonHeaders) : new Map<number, TaxonColumnName>();
    // a PANGAEA file whose parameter list could not be matched to its columns: its table-header abbreviations are the names, and that is said
    if (sin.shape === 'wide' && file.kind === 'pangaea' && cols.taxonHeaders.length > 0 && !pangaeaNamesUsed(file, sheet)) findings.push(makeConvertFinding('CONV-PANGAEA-NAMES-FALLBACK', { ...base }));
    // a long sheet with a taxon column and NO quantity column never gets CONV-NO-TAXON (the taxon is there) nor the quantity declaration / missing occurrences, which would only repeat it:
    // with no measured-variable column either it is a species list (CONV-SPECIES-LIST-NO-COUNTS); with other numbers in it, the quantity column is what is missing (CONV-TAXON-NO-QUANTITY)
    const taxonNoQuantity = sin.shape === 'long' && cols.taxonCell !== undefined && cols.quantity === undefined;
    const speciesList = taxonNoQuantity && !sin.mapping.columns.some((c) => c.role.kind === 'variable');
    // the user's tick: this sheet lists the species found and nobody counted them (OBIS needs occurrenceStatus, not a quantity); it needs a taxon, and for a long sheet no quantity column
    const presence = sin.presenceOnly === true && (sin.shape === 'wide' ? cols.taxonHeaders.length > 0 : cols.taxonCell !== undefined && cols.quantity === undefined);
    // "each row is its own record" (the person's tick, on a sheet ownRecordsEligible accepts): the occurrenceID is the sample and the source line; with no quantity column each row is one individual
    // (the tick says the rows are specimens), unless the person also ticked presence only, which wins
    const ownRows = sin.ownRecords === true && ownRecordsEligible(sin, sheet);
    const ownCount = ownRows && cols.quantity === undefined && !presence;
    let ownRowsWritten = 0;
    const missingTaxon = sin.shape === 'wide' ? cols.taxonHeaders.length === 0 : cols.taxonCell === undefined || cols.quantity === undefined;
    // a sheet with measured variables and NO taxon column (wide: no taxon header; long: no taxon cell column), NO quantity column and no unconfirmed taxon candidate (the user may still confirm one)
    // is environmental data only: one message instead of "no taxon", "kind of number" and "no occurrences". A mixed sheet keeps the messages above.
    const noTaxonColumn = sin.shape === 'wide' ? cols.taxonHeaders.length === 0 : cols.taxonCell === undefined;
    const envOnly = noTaxonColumn && cols.quantity === undefined && (sin.unconfirmedTaxa?.length ?? 0) === 0 && sin.mapping.columns.some((c) => c.role.kind === 'variable');
    if (envOnly) envOnlySheets++;
    else otherSheets++;
    if (envOnly) {
      // another sheet of the upload (not a profile file) that has a taxon column: the fix is to mark THIS sheet as a profile file, not to add species
      const taxaElsewhere = input.sheets.some((o) => o !== sin && o.profile === undefined && o.mapping.columns.some((c) => c.role.kind === 'taxon'));
      findings.push(makeConvertFinding('CONV-ENV-ONLY-SHEET', { ...base, ...(taxaElsewhere ? { params: { other: 'taxa' } } : {}) }));
    } else if (presence || ownCount) {
      /* the user said so: no count to declare and nothing to block */
    } else if (speciesList) findings.push(makeConvertFinding('CONV-SPECIES-LIST-NO-COUNTS', { ...base }));
    else if (taxonNoQuantity) findings.push(makeConvertFinding('CONV-TAXON-NO-QUANTITY', { ...base }));
    else if (missingTaxon) findings.push(makeConvertFinding('CONV-NO-TAXON', { ...base, params: { shape: sin.shape } }));

    // quantity declaration
    const resolution = resolveQuantity(sin.quantity, { decimalComma: dc, ...(cols.effort?.unit === undefined ? {} : { columnEffortUnit: cols.effort.unit }) });
    let quantity: ResolvedQuantity | undefined;
    let missing: string[] = resolution.ok ? [] : [...resolution.missing];
    if (resolution.ok) quantity = resolution.quantity;
    if (taxonNoQuantity && !presence && !ownCount) taxaWaitForQuantity = true; // its missing occurrences are no "environment-only upload" either
    if (sin.quantity?.effort?.source === 'column' && cols.effort === undefined) {
      missing = [...missing, 'effort column'];
      quantity = undefined;
    }
    if (presence) {
      quantity = undefined;
    } else if (ownCount) {
      // one individual per row: a count (OCOUNT01, no unit), nothing else is asked
      const own = resolveQuantity({ kind: 'count' });
      quantity = own.ok ? own.quantity : undefined;
      missing = [];
    } else if (!quantity || missing.length > 0) {
      if (missing.length === 0) missing = ['kind'];
      // a species list has no numbers to declare: CONV-SPECIES-LIST-NO-COUNTS already said what is missing
      if (!taxonNoQuantity && !envOnly) findings.push(makeConvertFinding('CONV-QUANTITY-UNDECLARED', { ...base, params: { missing: missing.join(', ') } }));
      quantity = undefined;
      // a sheet that HAS its taxon (and count) columns writes no occurrence only because the user has not said what the numbers are: that block already says what to do
      if (!missingTaxon) taxaWaitForQuantity = true;
    } else {
      if (quantity.effortInvalid !== undefined) findings.push(makeConvertFinding('CONV-EFFORT-VALUE-INVALID', { ...base, value: quantity.effortInvalid.text, params: { reason: quantity.effortInvalid.reason } }));
      if (quantity.noTypeFor !== undefined) findings.push(makeConvertFinding('CONV-NERC-UNKNOWN', { ...base, params: { what: quantity.noTypeFor } }));
      if (quantity.unitWithoutP06 !== undefined) findings.push(makeConvertFinding('CONV-UNIT-NO-P06', { ...base, params: { unit: quantity.unitWithoutP06 } }));
      if (quantity.effort && !quantity.effort.unitId) findings.push(makeConvertFinding('CONV-UNIT-NO-P06', { ...base, params: { unit: quantity.effort.unit } }));
    }
    const kind = quantity?.kind;
    const scale = quantity?.scale;
    if (scale !== undefined) {
      const words = Object.entries(scale.meanings).sort((a, b) => Number(a[0]) - Number(b[0])).map(([n, w]) => `${n} = ${w}`);
      methodSteps.push(`Sheet ${sheet.name} of ${fileName}: abundance classes ${scale.label}${words.length === 0 ? '' : `: ${words.join('; ')}`}`);
    }

    // depth columns: units must be metres
    findings.push(...depthUnitFindings(cols, sheet.rows, dc, base));

    const tabs = new Lines();
    const noCode = new Lines();
    const noReplicate = new Lines();
    const biomassNoKind = new Lines();
    // the texts of the count columns: the cells nobody has answered for (asked) and the ones an answer decided; the sheet's totals are what an answer is judged against
    const textsAsked = new TextCells();
    const textsDecided = new TextCells();
    const textTally: CountTextTally = { texts: new Map(), columns: new Map() };
    textTotals.set(rawInput.sheets.indexOf(sin), textTally);
    const negatives = new Lines();
    const notInteger = new Lines();
    const coverRange = new Lines();
    const classBad = new Lines();
    const effortBad = new Lines();
    const summaries = new Lines();
    const keptStats = new Lines();
    const presenceBad = new Lines();
    const statRows = scanStatisticRows(sheet.rows, [...indexesOf(specs.sampleId), ...keyColumns(pickedKey)], indexesOf(specs.station), indexesOf(specs.when, specs.dateParts?.year, specs.dateParts?.month, specs.dateParts?.day, specs.time, specs.lat, specs.lon));
    let zeros = 0;
    let presenceSkipped = 0;
    let naCells = 0;
    // a long sheet's rows with a taxon and no quantity: with nothing else they are counted and listed; with a biomass value they stay as an occurrence with no count; a zero with a biomass value is contradictory
    const naRows = new Lines();
    const stationRows: DataRow[] = [];
    const timeDates = timeColumnWithDates(sheet, specs, specs.time === undefined ? undefined : sin.dayMonthOrder?.[specs.time.index]);
    if (timeDates !== undefined) findings.push(timeDatesFinding(timeDates, base));
    const dateOrder = dateOrderRead(sin, sheet, specs, base);
    findings.push(...dateOrder.findings);
    const blankKept = new Lines();
    const zeroBiomass = new Lines();
    const noTaxon = new Lines();
    let taxonRowCount = 0;
    const rowsPerEvent = new Map<string, number>();
    const distinctTaxaSeen = new Set<string>();
    // other quantity-named columns that are filled on the rows counted as NA (a count column empty while the numbers sit in another)
    const naOther = new Map<string, number>();
    const biomassUnitUnclear = new Lines();
    // a biomass / weight column with no unit anywhere in its header: measurementUnit stays empty (nothing is guessed), and every such value is said
    const biomassUnitNone = new Lines();
    const biomassNoP06 = new Set<string>();
    const checkText = (field: string, line: number, value: string | undefined): void => {
      if (value !== undefined && hasTabOrNewline(value)) tabs.add(fileName, sheet.name, field, line, shownText(value));
    };
    // the words typed for an abundance class scale are written into the archive and the EML: a tab or line break there would break the tab-separated file
    if (scale !== undefined) for (const t of [scale.label, ...Object.values(scale.meanings)]) checkText('abundance class scale', sheet.headerLine, t);
    // a header with a tab or line break (wide taxon headers)
    for (const c of cols.taxonHeaders) checkText(c.header, sheet.headerLine, c.header.trim());

    // the sampling device and the mesh size of the sheet, written as eMoF rows on every sample (BioCheck warns when no instrument is present)
    let device: { label: string; uri?: string } | undefined;
    if (sin.device?.kind === 'known') device = { label: DEVICES[sin.device.key].label, uri: DEVICES[sin.device.key].uri };
    else if (sin.device?.kind === 'other' && sin.device.text.trim() !== '') {
      device = { label: sin.device.text.trim() };
      checkText('sampling device', sheet.headerLine, device.label);
    }
    let mesh: string | undefined;
    if (sin.meshUm !== undefined && sin.meshUm.trim() !== '') {
      const p = parseTypedNumber(sin.meshUm);
      if (p.ok) mesh = p.text;
      else findings.push(makeConvertFinding('CONV-MESH-INVALID', { ...base, value: sin.meshUm.trim(), params: { reason: p.reason } }));
    }

    // the position the person declared for the whole sheet: refused with one message per cause, applied to every sample otherwise
    const declared = readDeclaredPosition(sin);
    if (declared.kind === 'invalid') for (const r of declared.reasons) findings.push(makeConvertFinding('CONV-POSITION-DECLARED-INVALID', { ...base, ...(r.value === undefined ? {} : { value: r.value }), params: { reason: r.reason, ...(r.description === undefined ? {} : { description: r.description }) } }));

    // the measured-variable columns (stage 5): the identifiers the user confirmed for each, checked here (not believed because the page sent them). A unit identifier
    // counts only for a column that has a unit text. What is written into the file is checked for tabs and line breaks like every other text.
    const varState = cols.variables.map((v) => {
      const d = readDecision(sin.nerc, v.index, v.p01);
      checkText(v.header, sheet.headerLine, v.name);
      checkText(v.header, sheet.headerLine, v.unit);
      return { v, type: d.type, unit: unitPickFor(v.unit, d), written: false };
    });

    // the measured variables whose value belongs to the occurrence of the row: the same identifiers, picks and units as an event variable
    const occState = cols.occVars.map((v) => {
      const d = readDecision(sin.nerc, v.index, v.p01);
      checkText(v.header, sheet.headerLine, v.name);
      checkText(v.header, sheet.headerLine, v.unit);
      return { v, type: d.type, unit: unitPickFor(v.unit, d), written: false };
    });

    const depthOf = depthReader(cols, dc, collector, sheet.name);
    const seafloorOf = seafloorReader(cols, dc, collector, base);
    const noSiteDepth = new Lines();

    const effortOf = (row: RawRow): string | undefined => {
      const e = quantity?.effort;
      if (!e) return undefined;
      if (e.constant) return e.constant.text;
      const eff = cols.effort;
      if (!eff) return undefined;
      const raw = row.cells[eff.index] ?? null;
      const p = parseNumber(raw, dc);
      if (p.status === 'ok') {
        if (p.value < 0) {
          negatives.add(fileName, sheet.name, eff.header, row.line, String(raw).trim());
          return undefined;
        }
        if (p.value === 0) {
          effortBad.add(fileName, sheet.name, eff.header, row.line, '0');
          return undefined;
        }
        return valueText(raw, dc);
      }
      effortBad.add(fileName, sheet.name, eff.header, row.line, text(raw) ?? '(empty)');
      return undefined;
    };

    const ragged = raggedLines(file, sheet.name);
    // the rows held back as summary rows (a total word as the whole sample or station cell, or a part of a picked key; a statistic label of a block), read before any row is written: the person's answer holds for their number
    const summaryHold = (() => {
      const held = new Map<number, string>();
      const scan = metaParser(file, sheet, specs, new Collector(fileName), { whenUtc: isUtcBySource(file, specs.when?.header), ...(sin.dayMonthOrder === undefined ? {} : { dayMonthOrder: sin.dayMonthOrder }), ...(sin.yyOrder === undefined ? {} : { yyOrder: sin.yyOrder }) });
      for (const row of sheet.rows) {
        if (ragged.has(row.line)) continue;
        const m = scan(row);
        const keyRead = readKey?.(row);
        const code = keyRead === undefined ? m.sampleId : keyRead.id;
        const label = [code, m.station, ...(keyRead?.parts ?? [])].find((v) => v !== undefined && SUMMARY_LABEL.test(v)) ?? statRows.skipped.get(row.line);
        if (label !== undefined) held.set(row.line, label);
      }
      return summaryHoldOf(sin, held);
    })();
    // a quantity or a weight written again on rows that are not new animals (repeatedTotal.ts): read from the values before any row is written
    const analyse = (drop: boolean, real: boolean) =>
      sin.shape === 'long' && !presence && cols.taxonCell !== undefined
        ? analyseRepeats({ sheet, mapping: sin.mapping, decimalComma: dc, skipLines: (r) => ragged.has(r.line) || summaryHold.out(r.line) || noDateLeftOut?.has(r.line) === true, quantityKind: quantity?.kind ?? sin.quantity?.kind, realCounts: real, dropCopies: drop, keyColumns: keyColumns(pickedKey), ...(ownRows ? { ownRows: true } : {}) })
        : {};
    let analysis = analyse(sin.dropCopies === true, sin.realCounts === true);
    // An answer that switches a check off (drop the copies, take a total once, real counts) is honoured only when today's analysis finds the count it was given for
    let copiesFromFile = false;
    if (sin.dropCopies !== true && sin.dropCopiesCount !== undefined && analysis.copies?.copyLines.length === sin.dropCopiesCount) {
      copiesFromFile = true;
      analysis = analyse(true, sin.realCounts === true);
    }
    // "these are real counts" (from the page or from a companion file) is held only while today's analysis finds the same number of rows; it is then said, with the count, and can be asked again
    let realCountsHeld: { count: number; fromFile: boolean } | undefined;
    if (sin.realCounts !== true) {
      const rows = analysis.total?.affected.size;
      const page = sin.realCountsRows !== undefined && rows === sin.realCountsRows;
      const file = !page && sin.realCountsRowsFile !== undefined && rows === sin.realCountsRowsFile;
      if (page || file) {
        realCountsHeld = { count: rows as number, fromFile: file };
        analysis = analyse(copiesFromFile || sin.dropCopies === true, true);
      }
    }
    const repeated = analysis.total;
    const sameValue = analysis.same;
    const separated = analysis.separated;
    const copies = analysis.copies;
    const specimenCopies = analysis.specimenCopies;
    const takeOnce = repeated !== undefined && (sin.totalOnce === true || (sin.totalOnceCount !== undefined && repeated.collapsedGroups === sin.totalOnceCount));
    const dropCopies = copies !== undefined && (sin.dropCopies === true || copiesFromFile);
    // Q2 (own records only): "keep identical rows as separate records", honoured while today's analysis finds the number of copies it was given for; dropping wins when both were given
    const keptCopies = copies !== undefined && ownRows && !dropCopies && (sin.keepCopies === true || (sin.keepCopiesCount !== undefined && copies.copyLines.length === sin.keepCopiesCount));
    // the rows that are not converted: the repeats of a taken total, and the copies that are dropped. They still count for the sample (its code, its variables), not for an occurrence.
    const notConverted = new Set<number>([...(takeOnce ? repeated.skip : []), ...(takeOnce ? repeated.taxonOnly : []), ...(takeOnce ? repeated.oneOnce : []), ...(dropCopies ? copies.copyLines : [])]);
    {
      const k = `${fileName}\u0000${sheet.name}`;
      // the plain duplicate-identifier advice and the same-taxon warning give way to the finding that names the real defect of these rows
      const hide = new Set<number>([...(repeated !== undefined && !takeOnce ? repeated.affected : []), ...(copies !== undefined ? copies.lines : [])]);
      if (hide.size > 0) repeatedAffected.set(k, hide);
      if (separated !== undefined) separatedLines.set(k, new Set(separated.flatMap((x) => x.groups.flatMap((g) => g.lines))));
      if (sameValue !== undefined || separated !== undefined) sameValueLines.set(k, new Set([...(sameValue?.lines ?? []), ...(separated ?? []).flatMap((x) => x.groups.flatMap((g) => g.lines))]));
      if (specimenCopies !== undefined) copyLikeLines.set(k, new Set(specimenCopies.lines));
    }

    // Visits (CONV-ID-REVISIT): a code that repeats at ONE station on rows that differ in date (then time, then depth for a wide sheet) is one sample per visit, not a duplicate. The ID of such a
    // visit is `<station eventID>:<date>[T<time>][:<depth>m]:<code>` (the shape of the profile levels); every other ID is exactly as before. Read from the data BEFORE the rows get their IDs, never from
    // the order of the rows. Identical rows stay a real duplicate.
    // a biomass column of a long sheet holds a real value (a number above zero) in this row
    const rowHasBiomass = (row: RawRow): boolean =>
      cols.biomass.some((b) => {
        const bp = parseNumber(row.cells[b.index] ?? null, dc);
        return bp.status === 'ok' && bp.value > 0;
      });

    // a number in a column that is read as a value (a variable, a weight, a quantity, a taxon column): a row that holds one is never "nothing to record"
    const valueColumns = sin.mapping.columns.filter((c) => ['variable', 'biomass', 'quantity', 'taxon', 'effort'].includes(c.role.kind)).map((c) => c.index);
    const rowHasValue = (row: RawRow): boolean => valueColumns.some((i) => parseNumber(row.cells[i] ?? null, dc).status === 'ok');
    const positionColumns = sin.mapping.columns.filter((c) => ['latitude', 'longitude', 'depth', 'depthBelowSeafloor', 'pressure'].includes(c.role.kind)).map((c) => c.index);
    const rowHasPosition = (row: RawRow): boolean => positionColumns.some((i) => parseNumber(row.cells[i] ?? null, dc).status === 'ok');
    // anything at all in a column that is read (every role but "ignore"): a sample name, a date part, a station
    const readColumnIndexes = sin.mapping.columns.filter((c) => c.role.kind !== 'ignore').map((c) => c.index);
    const rowHasSomething = (row: RawRow): boolean => readColumnIndexes.some((i) => !isBlankCell(row.cells[i] ?? null));

    const visitIds = new Map<number, string>();
    const visitParts = new Set<string>();
    const visitGroups: { id: string; lines: number[] }[] = [];
    if (readKey === undefined) {
      const scan = metaParser(file, sheet, specs, new Collector(fileName), { whenUtc: isUtcBySource(file, specs.when?.header), ...(sin.dayMonthOrder === undefined ? {} : { dayMonthOrder: sin.dayMonthOrder }), ...(sin.yyOrder === undefined ? {} : { yyOrder: sin.yyOrder }) });
      const groups = new Map<string, { station: string | undefined; stationId: string | undefined; code: string; rows: { line: number; key: VisitKey }[]; mixed: boolean }>();
      for (const row of sheet.rows) {
        if (ragged.has(row.line) || summaryHold.out(row.line)) continue;
        const m = scan(row);
        const code = m.sampleId;
        if (code === undefined) continue;
        if (cols.replicate && text(row.cells[cols.replicate.index]) === undefined) continue;
        const stationText = m.station;
        const filled = sin.shape === 'wide' ? true : text(row.cells[cols.taxonCell?.index ?? -1]) !== undefined && (presence || ownCount || (cols.quantity !== undefined && (!isBlankCell(row.cells[cols.quantity.index] ?? null) || rowHasBiomass(row))));
        if (!filled) continue;
        const cruiseText = m.cruise ?? sin.cruise?.trim();
        const stationId = stationText === undefined ? undefined : stationEventId(cruiseText === '' ? undefined : cruiseText, stationText);
        const id = opts.prefixStation === true && stationId !== undefined ? stationPrefixedId(stationId, code) : code;
        const iso = m.datetime?.iso ?? '';
        const depth = m.depthMin ?? m.depth;
        const key: VisitKey = { date: m.datetime?.end ? `${iso.slice(0, 10)}/${m.datetime.end.iso.slice(0, 10)}` : iso.slice(0, 10), time: iso.length > 10 ? iso.slice(11) : '', depth: depth === undefined ? '' : String(depth) };
        const g = groups.get(id);
        if (g === undefined) groups.set(id, { station: stationText, stationId, code, rows: [{ line: row.line, key }], mixed: false });
        else {
          g.rows.push({ line: row.line, key });
          if (g.station !== stationText) g.mixed = true;
        }
      }
      for (const [id, g] of groups) {
        // another station with the same code is not a revisit: the station prefix is the way out there (codeCollision)
        if (g.mixed || g.station === undefined || g.stationId === undefined) continue;
        const level = visitLevel(g.rows.map((r) => r.key), sin.shape === 'wide' ? 3 : 2);
        if (level === 0) continue;
        for (let i = 0; i < level; i++) visitParts.add(VISIT_PARTS[i]);
        const lines: number[] = [];
        for (const r of g.rows) {
          const q = visitQualifier(r.key, level);
          // a row with none of the parts the group needs has no way to be told from the others: its ID stays, and it is then a duplicate like before
          if (q === '') continue;
          visitIds.set(r.line, `${g.stationId}:${q}:${g.code}`);
          lines.push(r.line);
        }
        if (lines.length > 0) visitGroups.push({ id: visitIds.get(lines[0])!, lines });
      }
    }

    // a depth the merge wrote in metres from a cell of another sheet keeps the text that sheet wrote ("33 ft") as verbatimDepth (SampleJoinInfo.rewritten)
    const joinedDepth = (d: DepthRead, line: number): DepthRead => {
      const joined = sin.sampleJoin;
      if (joined === undefined) return d;
      const written = (c: DepthCol | undefined): string | undefined => {
        const original = c === undefined || joined.columns[c.index]?.side !== 'resolved' ? undefined : joined.rewritten.get(`${line}:${c.index}`);
        return original === undefined || original === null ? undefined : String(original).trim();
      };
      const min = written(cols.depthMin ?? cols.depthPlain);
      const max = written(cols.depthMax ?? cols.depthPlain);
      return min === undefined && max === undefined ? d : { ...d, verbatim: { ...d.verbatim, ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) } };
    };

    for (const row of sheet.rows) {
      rowPos++;
      if (ragged.has(row.line)) {
        fate.row(row.line, 'ragged');
        continue;
      }
      if (noDateLeftOut?.has(row.line) === true) {
        fate.row(row.line, 'no-event-date');
        continue;
      }
      const parsed = parse(row);
      const m = declared.kind === 'ok' ? { ...parsed, lat: declared.lat, lon: declared.lon } : parsed;
      const keyRead = readKey?.(row);
      const code = keyRead === undefined ? m.sampleId : keyRead.id;
      const stationText = m.station;
      const wideHasValue = cols.taxonHeaders.some((c) => !isBlankCell(row.cells[c.index] ?? null));
      const taxonCellText = cols.taxonCell ? text(row.cells[cols.taxonCell.index]) : undefined;
      // long: a row is a record when it has a taxon and a value (an empty value is "no record"); wide: a row with any species cell or a sample code
      const longHasValue = presence || ownCount ? true : cols.quantity ? !isBlankCell(row.cells[cols.quantity.index] ?? null) : false;
      // a long row with a taxon and a blank / NA quantity: a real (positive) biomass value is a measurement of that taxon, so the row stays as an occurrence with no count; nothing else is evidence of the taxon
      // (a measured variable is written once per sample, not per taxon, and says nothing about this one)
      if (sin.shape === 'long' && !presence && cols.taxonCell !== undefined && taxonCellText !== undefined) {
        taxonRowCount++;
        distinctTaxaSeen.add(taxonCellText.toLowerCase());
      }
      const quantityBlank = sin.shape === 'long' && !presence && cols.quantity !== undefined && cols.taxonCell !== undefined && taxonCellText !== undefined && !longHasValue;
      const biomassOnly = quantityBlank && rowHasBiomass(row);
      // a sample the description sheet describes and the results sheet does not have (a confirmed join): an event, no occurrence
      const descOnly = sin.sampleJoin?.descriptionOnly.has(row.line) === true;
      const relevant = descOnly || (sin.shape === 'wide' ? wideHasValue || code !== undefined : taxonCellText !== undefined && (longHasValue || biomassOnly));
      // conservative: only the exact word as the WHOLE sample or station cell ("Total Bay" is a station)
      // (a label in a part of a picked sample key is the same row: "Total" in the station column of a key of station and cast)
      if (summaryHold.held.has(row.line)) summaries.add(fileName, sheet.name, 'sample', row.line, summaryHold.held.get(row.line));
      if (summaryHold.out(row.line)) {
        fate.row(row.line, summaryHold.answer === undefined ? 'summary-undecided' : 'summary-row');
        continue;
      }
      const keptLabel = statRows.kept.get(row.line);
      if (keptLabel !== undefined) keptStats.add(fileName, sheet.name, 'sample', row.line, keptLabel);
      // a row with a number and no taxon name is not converted and is said (it would vanish silently): a count or a weight with nothing to attach it to
      if (sin.shape === 'long' && !presence && cols.taxonCell !== undefined && cols.quantity !== undefined && taxonCellText === undefined && (!isBlankCell(row.cells[cols.quantity.index] ?? null) || rowHasBiomass(row))) {
        noTaxon.add(fileName, sheet.name, cols.taxonCell.header, row.line);
        fate.row(row.line, 'no-taxon');
        continue;
      }
      if (!relevant) {
        // a row with a taxon and nothing to record: counted and listed, never silently dropped (a wide sheet's empty cell is the normal sparse matrix and is not counted)
        if (quantityBlank) {
          const raw = row.cells[cols.quantity?.index ?? 0] ?? null;
          naRows.add(fileName, sheet.name, cols.quantity?.header ?? '', row.line, typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : 'empty');
          for (const c of sin.mapping.columns) {
            if (c.index === cols.quantity?.index || (c.role.kind !== 'ignore' && c.role.kind !== 'variable' && c.role.kind !== 'biomass') || !(isQuantityHeader(c.header) || isTotalHeader(c.header))) continue;
            if (!isBlankCell(row.cells[c.index] ?? null)) naOther.set(c.header.trim(), (naOther.get(c.header.trim()) ?? 0) + 1);
          }
          fate.row(row.line, 'quantity-blank');
        } else {
          // a row that holds anything in a column that is read is never "nothing to record": the reason says which part is missing
          fate.row(
            row.line,
            !rowHasSomething(row)
              ? 'nothing-to-record'
              : sin.shape === 'wide'
                ? // no measured value and no sample code: a spacer, a station header or a comment row is understood and listed (a row that holds a value goes on to the sample code check below)
                  rowHasPosition(row)
                  ? 'position-no-taxon'
                  : 'sample-no-taxon'
                : taxonCellText !== undefined && cols.quantity === undefined && !presence
                  ? 'taxon-no-quantity'
                  : rowHasValue(row)
                    ? 'value-no-taxon'
                    : rowHasPosition(row)
                      ? 'position-no-taxon'
                      : 'sample-no-taxon',
          );
        }
        continue;
      }
      if (code === undefined) {
        noCode.add(fileName, sheet.name, cols.sampleId?.header ?? '', row.line);
        fate.row(row.line, 'no-code');
        continue;
      }
      if (keyRead?.blankPart === true) keyBlank.add(fileName, sheet.name, '', row.line);
      const cruiseText = m.cruise ?? sin.cruise?.trim();
      const cruise = cruiseText === '' ? undefined : cruiseText;
      if (stationText !== undefined) stationRows.push(stationRowOf(fileName, sheet.name, row.line, m, stationText, cruise));
      if (specs.sampleId && readKey === undefined) checkText(specs.sampleId.header, row.line, code);
      if (specs.station && stationText !== undefined) checkText(specs.station.header, row.line, stationText);
      if (specs.cruise && m.cruise !== undefined) checkText(specs.cruise.header, row.line, m.cruise);

      const stationId = stationText === undefined ? undefined : stationEventId(cruise, stationText);
      const sampleEventId = visitIds.get(row.line) ?? (opts.prefixStation === true && stationId !== undefined && readKey === undefined ? stationPrefixedId(stationId, code) : code);
      // a replicate column: the row belongs to a replicate event `<sample eventID>:<value>` under the sample, and everything the row carries hangs on the replicate
      const replicate = cols.replicate ? text(row.cells[cols.replicate.index]) : undefined;
      if (cols.replicate && replicate === undefined) {
        noReplicate.add(fileName, sheet.name, cols.replicate.header, row.line);
        fate.row(row.line, 'no-replicate');
        continue;
      }
      if (cols.replicate) checkText(cols.replicate.header, row.line, replicate);
      const eventId = replicate === undefined ? sampleEventId : `${sampleEventId}:${replicate}`;
      noteId(eventId, row.line);
      if (sin.shape === 'long' && !presence && cols.taxonCell !== undefined && !descOnly) rowsPerEvent.set(sampleEventId, (rowsPerEvent.get(sampleEventId) ?? 0) + 1);
      const depth = joinedDepth(depthOf(row), row.line);
      const sf = seafloorOf.read(row);
      if (sf !== undefined && depth.min === undefined && depth.max === undefined) noSiteDepth.add(fileName, sheet.name, cols.seafloor?.header ?? '', row.line);
      const effort = effortOf(row);
      const date = m.datetime;
      const dateText = date === undefined ? undefined : eventDateText(date);
      const source: SourceRef = { file: fileName, sheet: sheet.name, line: row.line };

      const earlier = samples.get(eventId);
      let acc: SampleAcc;
      if (earlier) {
        const mergeable = sin.shape === 'long' && earlier.shape === 'long' && earlier.sheetKey === sheetKey && earlier.station === stationText;
        if (!mergeable) {
          // the same eventID from another row of a wide sheet, another sheet, or another station (long): never merged
          let d = dups.get(eventId);
          if (!d) {
            dups.set(eventId, (d = new Map()));
            for (const l of earlier.lines) addPlace(d, earlier.source.file, earlier.source.sheet, l);
          }
          addPlace(d, fileName, sheet.name, row.line);
          fate.row(row.line, 'duplicate-event');
          continue;
        }
        acc = earlier;
        acc.lines.push(row.line);
        const differs = (what: string): void => void acc.conflicts.add(what);
        if (acc.dateText !== dateText) differs('date');
        if (!sameNumber(acc.site.lat, m.lat) || !sameNumber(acc.site.lon, m.lon)) differs('position');
        if (!sameNumber(acc.site.depthMin, depth.min) || !sameNumber(acc.site.depthMax, depth.max)) differs('depth');
        if (acc.site.distanceText !== sf?.text) differs('depth below seafloor');
        if (acc.effortText !== effort) differs('sample size');
      } else {
        const site: SampleSite = { id: eventId, code: replicate ?? code, source };
        fate.event(row.line);
        const whenText = [specs.when, specs.dateParts?.year, specs.dateParts?.month, specs.dateParts?.day, specs.time].map((sp) => (sp === undefined ? '' : String(row.cells[sp.index] ?? '').trim())).join('|');
        if (whenText !== '|') site.whenText = whenText;
        if (replicate !== undefined) {
          site.eventType = 'replicate';
          site.parentSample = { id: sampleEventId, code };
        }
        if (stationText !== undefined) site.stationCode = stationText;
        if (cruise !== undefined) site.cruiseCode = cruise;
        if (date) site.date = date;
        if (m.lat !== undefined && m.lon !== undefined) {
          site.lat = m.lat;
          site.lon = m.lon;
          if (m.latDecimals !== undefined) site.latDecimals = m.latDecimals;
          if (m.lonDecimals !== undefined) site.lonDecimals = m.lonDecimals;
          const latText = declared.kind === 'ok' ? declared.latText : specs.lat ? sourceNumberText(row.cells[specs.lat.index], dc, m.lat) : undefined;
          const lonText = declared.kind === 'ok' ? declared.lonText : specs.lon ? sourceNumberText(row.cells[specs.lon.index], dc, m.lon) : undefined;
          if (latText !== undefined) site.latText = latText;
          if (lonText !== undefined) site.lonText = lonText;
          if (declared.kind === 'ok') {
            site.coordinateUncertaintyInMeters = declared.uncertainty;
            site.georeferenceRemarks = DECLARED_POSITION_REMARK;
          }
        }
        if (depth.min !== undefined) site.depthMin = depth.min;
        if (depth.max !== undefined) site.depthMax = depth.max;
        if (depth.decimals !== undefined) site.depthDecimals = depth.decimals;
        if (depth.minText !== undefined) site.depthMinText = depth.minText;
        if (depth.maxText !== undefined) site.depthMaxText = depth.maxText;
        if (depth.verbatim !== undefined) site.depthVerbatim = depth.verbatim;
        if (sf !== undefined) site.distanceText = sf.text;
        if (effort !== undefined && quantity?.effort) {
          site.sampleSizeValue = effort;
          site.sampleSizeUnit = quantity.effort.unit;
        }
        acc = {
          site,
          sheetKey,
          shape: sin.shape,
          lines: [row.line],
          conflicts: new Set(),
          source,
          effortWritten: false,
          deviceWritten: false,
          varValues: new Map(),
          ...(stationText === undefined ? {} : { station: stationText }),
          ...(dateText === undefined ? {} : { dateText }),
          ...(effort === undefined ? {} : { effortText: effort }),
        };
        samples.set(eventId, acc);
      }
      if (!acc.deviceWritten) {
        acc.deviceWritten = true;
        if (device) {
          measurements.push({
            target: { kind: 'event', id: eventId },
            role: 'device',
            measurementType: P01.instrument.label,
            measurementTypeId: P01.instrument.uri,
            measurementValue: device.label,
            ...(device.uri === undefined ? {} : { measurementValueId: device.uri }),
            source,
          });
        }
        if (mesh !== undefined) {
          measurements.push({
            target: { kind: 'event', id: eventId },
            role: 'mesh',
            measurementType: P01.meshSize.label,
            measurementTypeId: P01.meshSize.uri,
            measurementValue: mesh,
            measurementUnit: 'um',
            measurementUnitId: P06.um.uri,
            source,
          });
        }
      }
      if (acc.site.sampleSizeValue !== undefined && !acc.effortWritten && quantity?.effort) {
        acc.effortWritten = true;
        const e = quantity.effort;
        measurements.push({
          target: { kind: 'event', id: eventId },
          role: 'effort',
          measurementType: e.type.label,
          measurementTypeId: e.type.uri,
          measurementValue: acc.site.sampleSizeValue,
          measurementUnit: e.unit,
          ...(e.unitId ? { measurementUnitId: e.unitId.uri } : {}),
          source,
        });
      }

      // the measured variables of this row's sample: one eMoF row per column and sample event, on the SAMPLE event (eventID set, no occurrenceID). A text cell, an
      // empty cell and an NA write nothing (text and NA variants are reported like any number cell); a unit is written as given, never converted.
      for (const st of varState) {
        const v = st.v;
        const cell = row.cells[v.index] ?? null;
        const p = parseNumber(cell, dc);
        if (p.status === 'missing') continue;
        if (p.status === 'na-variant') {
          collector.add('ROW-NA-VARIANT', sheet.name, v.header, row.line, p.token);
          continue;
        }
        if (p.status === 'non-numeric') {
          collector.add('ROW-NON-NUMERIC', sheet.name, v.header, row.line, p.token);
          continue;
        }
        const written = valueText(cell, dc);
        const before = acc.varValues.get(v.index);
        if (before !== undefined) {
          // a long sheet repeats the sample on every row: the same value is the same measurement, another value is two values for one sample
          if (before !== written) acc.conflicts.add(`measured value (${v.header.trim()})`);
          fate.cell(rowPos, v.index, 'repeat-in-sample');
          continue;
        }
        acc.varValues.set(v.index, written);
        st.written = true;
        measurements.push(fate.from({
          target: { kind: 'event', id: eventId },
          role: 'variable',
          measurementType: measurementTypeText(st.type, v.name),
          ...(st.type ? { measurementTypeId: st.type.id } : {}),
          measurementValue: written,
          ...(v.unit === undefined ? (st.unit ? { measurementUnit: 'Dimensionless' } : {}) : { measurementUnit: v.unit }),
          ...(st.unit ? { measurementUnitId: st.unit.id } : {}),
          source: { ...source, column: v.header },
        }, v.index));
      }

      // a described sample with no results: the event and what hangs on it are written, no occurrence
      if (descOnly) {
        fate.event(row.line);
        continue;
      }
      // a repeat of a total taken once, or a copy that is dropped: nothing of the row is an occurrence (the sample above has had what it carries)
      if (notConverted.has(row.line)) {
        fate.row(row.line, repeated !== undefined && takeOnce && repeated.skip.has(row.line) ? 'repeat-total' : repeated !== undefined && takeOnce && repeated.taxonOnly.has(row.line) ? 'taxon-only-in-total' : repeated !== undefined && takeOnce && repeated.oneOnce.has(row.line) ? 'one-specimen-total' : 'copy-dropped');
        continue;
      }
      /* ---- the occurrences of this row ---- */
      const cells: { index?: number; verbatim: string; raw: unknown; column: string; idText?: string; columnRemark?: string; userId?: string; lifeStageCol?: string; qualifierCol?: string; nameId?: string }[] = [];
      if (sin.shape === 'wide') {
        for (const c of cols.taxonHeaders) {
          const n = taxonNames.get(c.index);
          cells.push({ index: c.index, verbatim: n?.verbatim ?? c.header.trim(), raw: row.cells[c.index] ?? null, column: c.header.trim(), ...(n === undefined ? {} : { idText: n.idText }), ...(n?.remark === undefined ? {} : { columnRemark: n.remark }) });
        }
      } else if (cols.taxonCell && (cols.quantity || presence || ownCount) && taxonCellText !== undefined) {
        const lifeStageCol = cols.lifeStage ? text(row.cells[cols.lifeStage.index]) : undefined;
        const qualifierCol = cols.qualifier ? text(row.cells[cols.qualifier.index]) : undefined;
        const userId = cols.occurrenceId ? text(row.cells[cols.occurrenceId.index]) : undefined;
        const idText = cols.taxonId ? text(row.cells[cols.taxonId.index]) : undefined;
        // the taxon ID of the sheet, never looked up: an AphiaID column (whole numbers only) as the urn:lsid, any other taxon ID column as given
        const nameId = idText === undefined || cols.taxonId === undefined ? undefined : sheetNameId(cols.taxonId, idText);
        if (cols.taxonId) checkText(cols.taxonId.header, row.line, idText);
        if (cols.taxonCell) checkText(cols.taxonCell.header, row.line, taxonCellText);
        if (cols.lifeStage) checkText(cols.lifeStage.header, row.line, lifeStageCol);
        if (cols.qualifier) checkText(cols.qualifier.header, row.line, qualifierCol);
        if (cols.occurrenceId) checkText(cols.occurrenceId.header, row.line, userId);
        cells.push({
          ...(cols.quantity === undefined ? {} : { index: cols.quantity.index }),
          verbatim: taxonCellText,
          // a presence list has no quantity: every taxon row is a mark
          raw: cols.quantity ? (row.cells[cols.quantity.index] ?? null) : ownCount ? 1 : 'x',
          column: cols.taxonCell.header,
          ...(userId === undefined ? {} : { userId }),
          ...(nameId === undefined ? {} : { nameId }),
          ...(lifeStageCol === undefined ? {} : { lifeStageCol }),
          ...(qualifierCol === undefined ? {} : { qualifierCol }),
        });
      }
      // the reason a cell has no record: its own cell when the column is known, else the row (a presence list of a long sheet has one cell per row)
      const cellFate = (cell: { index?: number }, reason: LedgerReason): void => (cell.index === undefined ? fate.row(row.line, reason) : fate.cell(rowPos, cell.index, reason));
      for (const cell of cells) {
        const raw = cell.raw as string | number | null;
        let p = parseNumber(raw, dc);
        const field = sin.shape === 'wide' ? cell.column : (cols.quantity?.header ?? cell.column);
        let status: 'present' | 'absent' = 'present';
        let value: number | undefined;
        let remarks: string | undefined;
        // the person said this text is an absence: it is the zero of the sheet, never a value the cover range or the class scale judges
        let absenceAnswered = false;
        if (presence) {
          const mark = presenceMark(raw, dc);
          if (mark.kind === 'blank') {
            // (NA, nd, n/a read as "no record" by presenceMark: a blank cell has nothing to account for, a cell with a word in it says why it has no record)
            if (typeof raw === 'string' && raw.trim() !== '') cellFate(cell, 'na-cell');
            continue;
          }
          if (mark.kind === 'unknown') {
            presenceBad.add(fileName, sheet.name, field, row.line, mark.text);
            cellFate(cell, 'bad-mark');
            continue;
          }
          if (mark.kind === 'absent') {
            // an absence only for a full species list; otherwise nothing is written (as a zero)
            if (!fullList) {
              presenceSkipped++;
              cellFate(cell, 'absent-mark');
              continue;
            }
            status = 'absent';
          }
        }
        if (!presence) {
          if (p.status === 'missing' && biomassOnly) {
            // no count, a biomass value: the taxon was there (present); the count is not invented
            blankKept.add(fileName, sheet.name, field, row.line);
          } else if (p.status === 'missing') {
            // a cell that says NA (not a blank one) is counted: it makes no record, and the user is told how many
            if (typeof raw === 'string' && raw.trim() !== '') {
              naCells++;
              cellFate(cell, 'na-cell');
            }
            continue;
          } else if (p.status === 'na-variant') {
            collector.add('ROW-NA-VARIANT', sheet.name, field, row.line, p.token);
            cellFate(cell, 'na-cell');
            continue;
          }
          // a text where a number is expected: said once per text, answered per text (or for the whole column); no word is read as an absence, a leave-out or a presence by itself
          if (p.status === 'non-numeric' && cell.index !== undefined) {
            const textKey = countTextKey(cell.index, p.token);
            textTally.texts.set(textKey, (textTally.texts.get(textKey) ?? 0) + 1);
            textTally.columns.set(cell.index, (textTally.columns.get(cell.index) ?? 0) + 1);
            const own = sin.countTexts !== undefined && Object.hasOwn(sin.countTexts, textKey) ? sin.countTexts[textKey] : undefined;
            // (a per-text answer that went stale makes the text ask again: the column's answer never takes it over)
            const column = own === undefined && sin.countTextsStale?.includes(textKey) !== true ? sin.countTextColumns?.[cell.index] : undefined;
            const given = own ?? column;
            if (given === undefined) {
              textsAsked.add(fileName, sheet.name, p.token, row.line, field, cell.index);
              cellFate(cell, 'count-text');
              continue;
            }
            textsDecided.add(fileName, sheet.name, p.token, row.line, field, cell.index, { answer: given.answer, fromColumn: own === undefined, fromFile: given.fromFile === true });
            if (given.answer === 'leave-out') {
              cellFate(cell, 'text-left-out');
              continue;
            }
            // an absence is the number 0 from here on: the zero path (absent with the full-list tick, else left out as a zero)
            if (given.answer === 'absence') {
              p = { status: 'ok', value: 0, decimals: 0 };
              absenceAnswered = true;
            }
          }
          if (p.status === 'missing') {
            /* a biomass-only row: no count to read */
          } else if (p.status === 'non-numeric') {
            // (a presence list with no quantity column: the cell is a mark of the list)
            checkText(field, row.line, p.token);
            remarks = p.token;
            stats.textCells++;
          } else {
            value = p.value;
            if (value < 0) {
              negatives.add(fileName, sheet.name, field, row.line, String(raw).trim());
              cellFate(cell, 'negative');
              continue;
            }
            if (kind === 'cover' && value > 100 && !absenceAnswered) {
              coverRange.add(fileName, sheet.name, field, row.line, String(raw).trim());
              cellFate(cell, 'cover-range');
              continue;
            }
            if (scale !== undefined && !absenceAnswered && (!Number.isInteger(value) || value < scale.min || value > scale.max)) {
              classBad.add(fileName, sheet.name, field, row.line, String(raw).trim());
              cellFate(cell, 'class-value');
              continue;
            }
            if (value === 0) {
              // a count of 0 with a weight is contradictory: it is treated as the zero it says (the weight is not written) and the rows are listed, so that neither is kept silently
              if (sin.shape === 'long' && cols.taxonCell !== undefined && rowHasBiomass(row)) {
                // a count of 0 with a mass above zero contradicts itself: never written as absent (a false absence), left out whatever the full-list tick says, and listed
                zeroBiomass.add(fileName, sheet.name, field, row.line);
              cellFate(cell, 'zero-with-biomass');
                continue;
              }
              if (!fullList) {
                zeros++;
              cellFate(cell, 'zero');
                continue;
              }
              status = 'absent';
            } else if (kind === 'count' && !Number.isInteger(value)) {
              notInteger.add(fileName, sheet.name, field, row.line, String(raw).trim());
              cellFate(cell, 'not-integer');
              continue;
            }
          }
        }
        const sp = splitOf(cell.verbatim);
        // what the file says about the column (a PANGAEA parameter comment) and the text of a text cell: both stay with the record
        const occRemarks = [cell.columnRemark, remarks].filter((x): x is string => x !== undefined && x !== '').join('; ');
        checkText(cell.column, row.line, occRemarks);
        const lifeStage = cell.lifeStageCol ?? sp.lifeStage;
        const qualifier = cell.qualifierCol ?? sp.identificationQualifier;
        // what the user typed into an approved split is written too: a tab or line break there would break the tab-separated file
        checkText(cell.column, row.line, sp.scientificName);
        checkText(cell.column, row.line, sp.identificationQualifier);
        checkText(cell.column, row.line, sp.lifeStage);
        const id = sin.shape === 'wide' ? occurrenceIdWide(eventId, cell.idText ?? cell.verbatim) : (cell.userId ?? (ownRows ? occurrenceIdOwnRow(eventId, row.line) : occurrenceIdLong(eventId, cell.verbatim, cell.lifeStageCol)));
        noteId(id, row.line);
        if (ownRows) ownRowsWritten++;
        const occSource: SourceRef = { ...source, column: cell.column };
        const occ: OccRec = {
          id,
          eventId,
          verbatimIdentification: cell.verbatim,
          scientificName: sp.scientificName,
          occurrenceStatus: status,
          source: occSource,
          ...(qualifier === undefined ? {} : { identificationQualifier: qualifier }),
          ...(lifeStage === undefined ? {} : { lifeStage }),
          ...(cell.nameId === undefined ? {} : { scientificNameId: cell.nameId }),
          ...(sp.sex === undefined ? {} : { sex: sp.sex }),
          ...(occRemarks === '' ? {} : { occurrenceRemarks: occRemarks }),
        };
        if (cols.quantityType && sin.shape === 'long') {
          const qt = text(row.cells[cols.quantityType.index]);
          if (qt !== undefined) occ.sourceQuantityType = qt;
        }
        if (value !== undefined) occ.quantityText = valueText(raw, dc);
        if (kind === 'count' && value !== undefined) {
          occ.individualCount = value;
          if (status === 'present') {
            occ.organismQuantity = value;
            occ.organismQuantityType = 'individuals';
          }
        }
        // a cover and an abundance class are an organismQuantity with their own type, never an individualCount
        if (status === 'present' && value !== undefined && kind === 'cover') {
          occ.organismQuantity = value;
          occ.organismQuantityType = COVER_TYPE;
        }
        if (status === 'present' && value !== undefined && scale !== undefined) {
          occ.organismQuantity = value;
          occ.organismQuantityType = `abundance class ${scale.label}`;
        }
        // measurements: absent records have none; a text cell has no number
        if (status === 'present' && value !== undefined && quantity) {
          const t = quantity.type;
          measurements.push({
            target: { kind: 'occurrence', id },
            role: quantity.kind,
            measurementType: scale !== undefined ? `abundance class (${scale.label})` : (t?.label ?? ''),
            ...(t || scale !== undefined || quantity.noTypeFor === undefined ? {} : { measurementTypeFallback: quantity.noTypeFor.charAt(0).toUpperCase() + quantity.noTypeFor.slice(1) }),
            ...(t ? { measurementTypeId: t.uri } : {}),
            // a count and a class are whole numbers: written as the number organismQuantity has ("3.0" is 3 in both)
            measurementValue: quantity.kind === 'count' || scale !== undefined ? String(value) : valueText(raw, dc),
            ...(quantity.kind === 'count' || scale !== undefined ? {} : { measurementUnit: quantity.unit ?? '' }),
            ...(quantity.unitId ? { measurementUnitId: quantity.unitId.uri } : {}),
            ...(() => {
              // an abundance class says what the class means when the person typed it; a mass per sample says the sample size when one is declared
              const words = scale === undefined ? undefined : scale.meanings[value];
              const size = quantity.perSample === true && acc.site.sampleSizeValue !== undefined && quantity.effort !== undefined ? `per sample of ${acc.site.sampleSizeValue} ${quantity.effort.unit}` : undefined;
              const remark = words ?? size;
              return remark === undefined ? {} : { measurementRemarks: remark };
            })(),
            source: occSource,
          });
        }
        // biomass / weight columns next to the quantity: one eMoF row of THIS occurrence per column, the value as written and the unit of the header, never converted. The kind of mass
        // (wet, dry, ash-free dry) decides the concept; while it is open no measurementTypeID is written (CONV-BIOMASS-KIND-UNSET). A sample size, when declared, is only said in the remarks.
        if (status === 'present' && sin.shape === 'long' && cols.taxonCell !== undefined) {
          for (const b of cols.biomass) {
            const bcell = row.cells[b.index] ?? null;
            // a weight that is a total repeated on size classes, taken once: written on the first row of each group only, and said to be the total of the taxon
            const reducedWeight = takeOnce && repeated.columns.some((c) => c.index === b.index);
            if (reducedWeight && repeated.omitWeight.has(row.line)) {
              fate.cell(rowPos, b.index, 'repeat-total');
              continue;
            }
            const bp = parseNumber(bcell, dc);
            if (bp.status === 'missing') continue;
            if (bp.status === 'na-variant') {
              collector.add('ROW-NA-VARIANT', sheet.name, b.header, row.line, bp.token);
              continue;
            }
            if (bp.status === 'non-numeric') {
              collector.add('ROW-NON-NUMERIC', sheet.name, b.header, row.line, bp.token);
              continue;
            }
            const concept = biomassKindConcept(b.basis);
            const hu = unitFromHeader(b.header);
            // the unit of the header, else a mass unit written as a word of the name ("weight_kg_total", "wt_mg"): the kg is in the header and must not be lost
            // WHOLE (kg/km2 stays kg per km2); a name whose unit is not understood in full leaves the unit empty and is said, never a partial unit
            const bracketed = /[[(][^[\]()]+[\])]\s*$/.test(stripTypeSuffix(b.header));
            const fromName = bracketed ? {} : biomassNameUnit(b.header);
            const unitText = fromName.unit ?? (fromName.unclear !== undefined ? undefined : hu.unitText);
            if (fromName.unclear !== undefined) biomassUnitUnclear.add(fileName, sheet.name, b.header, row.line, fromName.unclear);
            else if (unitText === undefined) biomassUnitNone.add(fileName, sheet.name, b.header, row.line);
            const unit = biomassUnit(unitText);
            if (unitText !== undefined && unit.id === undefined) biomassNoP06.add(unitText);
            // two biomass columns of one kind (or both open) would write the same measurementType twice: the column name tells them apart
            const same = cols.biomass.filter((x) => x.basis === b.basis);
            const clash = same.length > 1;
            // the name without the unit tells them apart; when two columns differ only by the unit ("Biomass [g m-2]", "Biomass [kg]") the whole header does
            const names = same.map((x) => unitFromHeader(x.header).name || x.header.trim());
            const tag = new Set(names).size < names.length ? b.header.trim() : hu.name || b.header.trim();
            const sizeValue = acc.site.sampleSizeValue;
            const sizeUnit = quantity?.effort?.unit;
            if (concept === undefined) biomassNoKind.add(fileName, sheet.name, b.header, row.line);
            measurements.push(fate.from({
              target: { kind: 'occurrence', id },
              role: 'biomass',
              measurementType: `${concept?.label ?? 'biomass'}${clash ? ` (${tag})` : ''}`,
              ...(concept ? { measurementTypeId: concept.uri } : {}),
              measurementValue: valueText(bcell, dc),
              ...(unitText === undefined ? {} : { measurementUnit: unitText }),
              ...(unit.id ? { measurementUnitId: unit.id.uri } : {}),
              ...(() => {
                const parts = [
                  ...(sizeValue !== undefined && sizeUnit !== undefined && !unit.perUnit ? [`per sample of ${sizeValue} ${sizeUnit}`] : []),
                  ...(reducedWeight && repeated.first.has(row.line) ? ['total for the taxon in the sample, repeated on every row of the source and written once'] : []),
                ];
                return parts.length === 0 ? {} : { measurementRemarks: parts.join('; ') };
              })(),
              source: { ...occSource, column: b.header },
            }, b.index));
          }
        }
        // a measured variable whose value belongs to the occurrence of this row (a length of each fish): one eMoF row of THIS occurrence, the value and the unit as given
        if (status === 'present' && sin.shape === 'long' && cols.taxonCell !== undefined && takeOnce && repeated.quantityRepeats && repeated.first.has(row.line)) {
          // the values of the organisms of a total taken once are not written on its first row (they would be one organism's value for the whole lot): said in the ledger
          for (const st of occState) fate.cell(rowPos, st.v.index, 'repeat-total');
        }
        if (status === 'present' && sin.shape === 'long' && cols.taxonCell !== undefined && !(takeOnce && repeated.quantityRepeats && repeated.first.has(row.line))) {
          for (const st of occState) {
            const v = st.v;
            const vcell = row.cells[v.index] ?? null;
            const vp = parseNumber(vcell, dc);
            if (vp.status === 'missing') continue;
            if (vp.status === 'na-variant') {
              collector.add('ROW-NA-VARIANT', sheet.name, v.header, row.line, vp.token);
              continue;
            }
            if (vp.status === 'non-numeric') {
              collector.add('ROW-NON-NUMERIC', sheet.name, v.header, row.line, vp.token);
              continue;
            }
            st.written = true;
            measurements.push(fate.from({
              target: { kind: 'occurrence', id },
              role: 'variable',
              measurementType: measurementTypeText(st.type, v.name),
              ...(st.type ? { measurementTypeId: st.type.id } : {}),
              measurementValue: valueText(vcell, dc),
              ...(v.unit === undefined ? (st.unit ? { measurementUnit: 'Dimensionless' } : {}) : { measurementUnit: v.unit }),
              ...(st.unit ? { measurementUnitId: st.unit.id } : {}),
              source: { ...occSource, column: v.header },
            }, v.index));
          }
        }
        occurrences.push(cell.index === undefined ? occ : fate.from(occ, cell.index));
        if (status === 'present') stats.present++;
        else stats.absent++;

        // identifiers: one occurrenceID once, whoever repeats it
        const first = firstOcc.get(id);
        if (first) {
          let d = repeatedOcc.get(id);
          if (!d) {
            repeatedOcc.set(id, (d = new Map()));
            addPlace(d, first.file, first.sheet, first.line);
          }
          addPlace(d, fileName, sheet.name, row.line);
        } else firstOcc.set(id, { file: fileName, sheet: sheet.name, line: row.line });
        refOf.set(occ, sin.shape === 'wide' ? cell.column : `line ${row.line}`);
      }
    }

    if (pickedKey !== undefined) {
      // the samples the key made and the rows each has, as the export will have them (a replicate is an event under its sample, not a sample: its rows count for the sample they belong to)
      const bySample = new Map<string, number>();
      for (const a of samples.values()) if (a.sheetKey === sheetKey) bySample.set(a.site.parentSample?.id ?? a.site.id, (bySample.get(a.site.parentSample?.id ?? a.site.id) ?? 0) + a.lines.length);
      const per = [...bySample.values()].sort((a, b) => a - b);
      const mid = per.length === 0 ? 0 : per.length % 2 === 1 ? per[(per.length - 1) / 2] : (per[per.length / 2 - 1] + per[per.length / 2]) / 2;
      keyReports.push({
        file: fileName,
        sheet: sheet.name,
        samples: bySample.size,
        rows: per.reduce((n, x) => n + x, 0),
        rowsPerSample: { min: per[0] ?? 0, max: per[per.length - 1] ?? 0, median: mid },
        blank: [...fate.rows.values()].filter((r) => r === 'no-code').length,
        blankParts: keyBlank.entries().reduce((n, e) => n + e.lines.length, 0),
        tooLong: keyTooLong.entries().reduce((n, e) => n + e.lines.length, 0),
        columns: [...pickedKey.columns],
      });
    }

    const flatValue = isFlatSheet(sin) ? sin.mapping.columns.find((c) => c.role.kind === 'measurementValue') : undefined;
    if (flatValue !== undefined) measurements.push(...flatMeasurements(sin, occurrences.slice(occurrencesBefore), fate, findings));
    {
      const wide = sin.shape === 'wide';
      const longBiology = sin.shape === 'long' && cols.taxonCell !== undefined;
      ledger.push(
        buildSheetLedger({
          file: fileName,
          sheet,
          kind: sin.shape,
          inputIndex: rawInput.sheets.indexOf(sin),
          mapping: sin.mapping,
          decimalComma: dc,
          fate,
          eventColumns: [...readColumns(sin, cols, specs, ownCount)],
          ...(sheet.pivot === undefined ? {} : { pivot: sheet.pivot }),
          taxonColumns: wide ? cols.taxonHeaders.map((c) => c.index) : [],
          occurrenceColumns: wide ? cols.taxonHeaders.map((c) => c.index) : longBiology && cols.quantity !== undefined ? [cols.quantity.index] : [],
          measurementColumns: [...cols.variables.map((v) => v.index), ...(flatValue === undefined ? [] : [flatValue.index]), ...(longBiology && (cols.quantity !== undefined || presence || ownCount) ? [...cols.biomass, ...cols.occVars].map((b) => b.index) : [])],
          hasTaxa: cols.taxonHeaders.length > 0 || cols.taxonCell !== undefined,
          presence,
          ...(sin.sampleJoin === undefined || sin.sampleJoin.descriptionOnly.size === 0 ? {} : { describedLines: new Set(sin.sampleJoin.descriptionOnly.keys()) }),
          occurrences: occurrences.slice(occurrencesBefore),
          measurements: measurements.slice(measurementsBefore),
        }),
      );
    }
    pushAll(findings, reportVariables([...varState, ...occState], base, [], nercStats));
    // the columns that were written on the occurrences of the rows, said once (the user can undo it by the tick "of each organism" on the column's role)
    // the columns of a long sheet that are a function of the taxon and were left out (a species code, a trophic level): said once, so that nothing is dropped in silence
    let attrNames: string[] = [];
    if (sin.shape === 'long' && cols.taxonCell !== undefined) {
      const asProposals = sin.mapping.columns.map((c) => ({ ...c, cleanHeader: c.header, confidence: 'high' as const, reason: '' }));
      const taxonAt = cols.taxonCell.index;
      const attrs = sin.mapping.columns
        .filter((c) => {
          // only a NUMERIC column is a candidate (a text column - a rank, a common name - is ignored as text and is no measurement lost)
          // (a column the person set to ignore is named by CONV-COLUMN-IGNORED: this finding lists the converter's own proposals)
          if (c.role.kind !== 'ignore' || c.index === taxonAt || chosenIgnore(sin, c.index)) return false;
          const vals = sheet.rows.map((r) => r.cells[c.index] ?? null).filter((v) => !isBlankCell(v));
          return vals.length > 0 && vals.every((v) => parseNumber(v, dc).status === 'ok');
        })
        .filter((c) => isTaxonAttribute(sheet, taxonAt, c.index, c.header, valuesRepeatWithinSample(sheet, asProposals, c.index, dc)))
        .map((c) => c.header.trim());
      attrNames = attrs;
      if (attrs.length > 0) findings.push(makeConvertFinding('CONV-TAXON-ATTRIBUTE-IGNORED', { ...base, params: { count: attrs.length, columns: attrs.join(', ') } }));
    }
    // the replicate column makes events under the samples: its column and their number are said (a replicate role is the user's, or the tool's low-confidence proposal; both are shown)
    if (cols.replicate !== undefined) {
      const replicateEvents = [...samples.values()].filter((a) => a.sheetKey === sheetKey && a.site.eventType === 'replicate').length;
      if (replicateEvents > 0) findings.push(makeConvertFinding('CONV-REPLICATE-EVENTS', { ...base, field: cols.replicate.header, params: { column: cols.replicate.header.trim(), count: replicateEvents } }));
    }
    const moved = occState.filter((st) => st.written).map((st) => st.v.header.trim());
    if (moved.length > 0) findings.push(makeConvertFinding('CONV-VALUE-PER-OCCURRENCE', { ...base, params: { count: moved.length, columns: moved.join(', ') } }));
    pushAll(findings, seafloorOf.findings());
    // the station checks of /check on the input rows (a station spanning hemispheres, a sign or digit typed wrongly): the output has no station name to compare, the station is a parent event
    stationSheets.push({ file: fileName, sheet: sheet.name, rows: stationRows });
    for (const e of noSiteDepth.entries()) findings.push(makeConvertFinding('CONV-SEAFLOOR-NO-SITE-DEPTH', { file: e.file, sheet: e.sheet, field: e.field, lines: e.lines, params: { count: e.lines.length } }));

    // sample-level conflicts of long sheets
    for (const a of samples.values()) {
      if (a.sheetKey !== sheetKey || a.conflicts.size === 0) continue;
      {
        // the tick "of each organism" is offered for a measured column that is no descriptor of the sample (a Tow, a Haul or a Cast differs between samples, never between organisms)
        const organism = [...a.conflicts].map((w) => /^measured value \((.*)\)$/.exec(w)?.[1]).find((h) => h !== undefined && nameKind(h, true) !== 'descriptor');
        findings.push(makeConvertFinding('CONV-SAMPLE-CONFLICT', { ...base, value: a.site.code, lines: a.lines, params: { what: [...a.conflicts].join(', '), count: 1, ...(organism === undefined ? {} : { organism }) } }));
      }
    }
    if (visitGroups.length > 0) {
      methodSteps.push(`Sheet ${sheet.name} of ${fileName}: a sample code repeated at one station is told apart by its visit; sample eventID = <station>:<date>[T<time>][:<depth>m]:<code>`);
      findings.push(makeConvertFinding('CONV-ID-REVISIT', { ...base, value: visitGroups[0].id, lines: visitGroups.flatMap((g) => g.lines).sort((a, b) => a - b), params: { count: visitGroups.length, by: VISIT_PARTS.filter((p) => visitParts.has(p)).join(', ') } }));
    }
    {
      const kinds = biomassNoKind.entries();
      if (kinds.length > 0) {
        const total = new Set(kinds.flatMap((e) => e.lines)).size;
        findings.push(makeConvertFinding('CONV-BIOMASS-KIND-UNSET', { ...base, field: kinds[0].field, lines: kinds.flatMap((e) => e.lines).sort((a, b) => a - b), params: { count: total, columns: kinds.map((e) => e.field.trim()).join(', ') } }));
      }
    }
    {
      const names = keyColumns(pickedKey).map((i) => sin.mapping.columns.find((c) => c.index === i)?.header.trim() ?? `#${i + 1}`).join(', ');
      for (const e of keyBlank.entries()) findings.push(makeConvertFinding('CONV-KEY-PART-BLANK', { file: e.file, sheet: e.sheet, lines: e.lines, params: { count: e.lines.length, columns: names } }));
      const usedPrefix = pickedKey === undefined ? '' : keyPrefixOf(pickedKey, file.kind, fileName, sheet.name);
      // (the name in front of every ID is said when it is a fifth or more of the longest ID)
      for (const e of keyTooLong.entries()) findings.push(makeConvertFinding('CONV-KEY-TOO-LONG', { file: e.file, sheet: e.sheet, lines: e.lines, value: longestId.slice(0, 60), params: { count: e.lines.length, max: MAX_EVENT_ID, longest: longestId.length, prefix: usedPrefix.slice(0, 60), prefixLength: usedPrefix.length, ...(usedPrefix.length * 5 >= longestId.length ? { prefixBig: 'yes' } : {}) } }));
      if (pickedKey !== undefined) {
        const roleOf = (i: number): string => sin.mapping.columns.find((c) => c.index === i)?.role.kind ?? 'ignore';
        for (const m of mixedKeyColumns(sheet, pickedKey.columns, dc, roleOf)) findings.push(makeConvertFinding('CONV-KEY-MIXED-NUMBERS', { ...base, field: sin.mapping.columns.find((c) => c.index === m.index)?.header.trim() ?? `#${m.index + 1}`, params: { examples: m.examples.join(', ') } }));
      }
      const report = keyReports.find((k) => k.file === fileName && k.sheet === sheet.name);
      if (report !== undefined) findings.push(makeConvertFinding('CONV-KEY-PICKED', { ...base, params: { samples: report.samples, rows: report.rows, columns: names, prefix: keyPrefixOf(pickedKey as SampleKey, file.kind, fileName, sheet.name), ...(sin.sampleKeyFromFile === true ? { fromFile: 'yes' } : {}) } }));
    }
    for (const e of noReplicate.entries()) findings.push(makeConvertFinding('CONV-REPLICATE-MISSING', { file: e.file, sheet: e.sheet, field: e.field, lines: e.lines, params: { count: e.lines.length } }));
    if (noCode.size > 0) {
      for (const e of noCode.entries()) findings.push(makeConvertFinding('CONV-SAMPLE-CODE-MISSING', { file: e.file, sheet: e.sheet, lines: e.lines, params: { count: e.lines.length, column: e.field === '' ? 'none' : e.field } }));
    }
    for (const e of tabs.entries()) findings.push(makeConvertFinding('CONV-TAB-IN-VALUE', { file: e.file, sheet: e.sheet, field: e.field, lines: e.lines, value: e.examples[0] ?? '', params: { count: e.lines.length } }));
    for (const e of textsAsked.entries()) {
      findings.push(makeConvertFinding('CONV-TEXT-IN-TAXON-CELL', { file: e.file, sheet: e.sheet, field: e.columns[0] ?? '', lines: e.lines, value: e.text, params: { count: e.cells, held: heldParam(e.indexes, e.text, textTally, e.cells), columns: e.columns.join(', '), indexes: e.indexes.join(','), columnTexts: columnTextsParam(e.indexes, textTally), heldAt: heldAtParam(e.indexes, e.text, textTally) } }));
    }
    for (const e of textsDecided.entries()) {
      findings.push(makeConvertFinding('CONV-COUNT-TEXT-DECIDED', { file: e.file, sheet: e.sheet, field: e.columns[0] ?? '', lines: e.lines, value: e.text, params: { count: e.cells, held: heldParam(e.indexes, e.text, textTally, e.cells), answer: e.answer ?? 'present', columns: e.columns.join(', '), indexes: e.indexes.join(','), columnTexts: columnTextsParam(e.indexes, textTally), heldAt: heldAtParam(e.indexes, e.text, textTally), ...(e.fromColumn ? { via: 'column' } : {}), ...(e.fromFile ? { fromFile: 'yes' } : {}) } }));
    }
    for (const e of negatives.entries()) findings.push(makeConvertFinding('CONV-NEGATIVE-QUANTITY', { file: e.file, sheet: e.sheet, field: e.field, lines: e.lines, value: e.examples[0] ?? '', params: { count: e.lines.length } }));
    for (const e of notInteger.entries()) findings.push(makeConvertFinding('CONV-COUNT-NOT-INTEGER', { file: e.file, sheet: e.sheet, field: e.field, lines: e.lines, value: e.examples[0] ?? '', params: { count: e.lines.length } }));
    for (const e of coverRange.entries()) findings.push(makeConvertFinding('CONV-COVER-RANGE', { file: e.file, sheet: e.sheet, field: e.field, lines: e.lines, value: e.examples[0] ?? '', params: { count: e.lines.length } }));
    for (const e of classBad.entries()) findings.push(makeConvertFinding('CONV-CLASS-VALUE', { file: e.file, sheet: e.sheet, field: e.field, lines: e.lines, value: e.examples[0] ?? '', params: { count: e.lines.length, scale: scale?.label ?? '' } }));
    for (const e of effortBad.entries()) findings.push(makeConvertFinding('CONV-EFFORT-INVALID', { file: e.file, sheet: e.sheet, field: e.field, lines: e.lines, value: e.examples[0] ?? '', params: { count: e.lines.length } }));
    findings.push(...summaryFindings(summaries.entries(), summaryHold));
    for (const e of keptStats.entries()) findings.push(makeConvertFinding('CONV-SUMMARY-ROW-KEPT', { file: e.file, sheet: e.sheet, lines: e.lines, value: e.examples.join(', '), params: { count: e.lines.length } }));
    for (const e of presenceBad.entries()) findings.push(makeConvertFinding('CONV-PRESENCE-VALUE', { file: e.file, sheet: e.sheet, field: e.field, lines: e.lines, value: e.examples.join(', '), params: { count: e.lines.length } }));
    if (naCells > 0) findings.push(makeConvertFinding('CONV-NA-SKIPPED', { ...base, params: { count: naCells } }));
    for (const e of naRows.entries()) {
      stats.naSkipped += e.lines.length;
      const quantityIndex = cols.quantity?.index;
      const wholeColumnEmpty = quantityIndex !== undefined && sheet.rows.every((r) => isBlankCell(r.cells[quantityIndex] ?? null));
      const others = [...naOther].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([h, n]) => `${h} (${n})`).join(', ');
      findings.push(makeConvertFinding('CONV-NA-SKIPPED', { file: e.file, sheet: e.sheet, field: e.field, lines: e.lines, value: e.examples.join(', '), params: { count: e.lines.length, rows: 'yes', ...(others === '' ? {} : { columns: others }), ...(wholeColumnEmpty ? { empty: 'yes' } : {}) } }));
      if (taxonRowCount > 0 && e.lines.length === taxonRowCount && cols.quantity !== undefined) emptyQuantity.push({ file: e.file, sheet: e.sheet, column: cols.quantity.header.trim(), rows: taxonRowCount });
    }
    for (const e of blankKept.entries()) {
      stats.blankKept += e.lines.length;
      findings.push(makeConvertFinding('CONV-QUANTITY-BLANK-KEPT', { file: e.file, sheet: e.sheet, field: e.field, lines: e.lines, params: { count: e.lines.length } }));
    }
    for (const e of noTaxon.entries()) findings.push(makeConvertFinding('CONV-TAXON-EMPTY-ROW', { file: e.file, sheet: e.sheet, field: e.field, lines: e.lines, params: { count: e.lines.length } }));
    for (const e of biomassUnitUnclear.entries()) findings.push(makeConvertFinding('CONV-BIOMASS-UNIT-UNCLEAR', { file: e.file, sheet: e.sheet, field: e.field, lines: e.lines, value: e.examples[0] ?? '', params: { count: e.lines.length } }));
    if (repeated !== undefined) {
      const columns = repeated.columns.map((c) => c.header).join(', ');
      const common = { columns, differs: repeated.differs, ...(repeated.quantityRepeats ? {} : { weight: 'yes' }) };
      if (takeOnce) {
        const left = repeated.quantityRepeats ? repeated.skip : repeated.omitWeight;
        if (left.size > 0) {
          findings.push(makeConvertFinding('CONV-QUANTITY-REPEATED-ONCE', { ...base, field: repeated.columns[0].header, lines: [...left].sort((a, b) => a - b), params: { ...common, count: left.size, groups: repeated.collapsedGroups, lost: repeated.lostColumns.join(', ') || repeated.differs, ...(sin.totalOnce !== true && sin.totalOnceFromFile === true ? { fromFile: 'yes' } : {}) } }));
        }
        if (repeated.disagree.length > 0) {
          findings.push(makeConvertFinding('CONV-QUANTITY-REPEATED', { ...base, field: repeated.columns[0].header, lines: repeated.disagree.flat().sort((a, b) => a - b), params: { ...common, count: repeated.disagree.length, of: repeated.of, disagree: 'yes', collapsed: repeated.collapsedGroups, covered: repeated.affected.size } }));
        }
      } else {
        findings.push(
          makeConvertFinding('CONV-QUANTITY-REPEATED', {
            ...base,
            field: repeated.columns[0].header,
            value: repeated.example,
            lines: [...repeated.affected].sort((a, b) => a - b),
            params: { ...common, count: repeated.groups, of: repeated.of, collapsed: repeated.collapsedGroups, covered: repeated.affected.size, ...(repeated.alternative === undefined ? {} : { alternative: repeated.alternative }) },
          }),
        );
      }
    }
    if (realCountsHeld !== undefined) findings.push(makeConvertFinding('CONV-QUANTITY-REAL-COUNTS', { ...base, params: { count: realCountsHeld.count, ...(realCountsHeld.fromFile ? { fromFile: 'yes' } : {}) } }));
    const round = (n: number): number => Math.round(n * 1000) / 1000;
    if (copies !== undefined) {
      // percentages and class numbers are not added up: no sums are shown (variant ':nosum'); the detection and the block are the same
      const noSum = kind === 'cover' || kind === 'class' || ownCount;
      const params = noSum ? { count: copies.copyLines.length, nosum: 'yes', ...(ownCount ? { own: 'yes' } : {}), ...(dropCopies && copiesFromFile && sin.dropCopiesFromFile === true ? { fromFile: 'yes' } : {}) } : { count: copies.copyLines.length, withCopies: round(copies.withCopies), withoutCopies: round(copies.withoutCopies), ...(dropCopies && copiesFromFile && sin.dropCopiesFromFile === true ? { fromFile: 'yes' } : {}) };
      if (keptCopies) findings.push(makeConvertFinding('CONV-ROW-COPIES-KEPT', { ...base, field: copies.column, lines: copies.copyLines, params: { count: copies.copyLines.length, ...(sin.keepCopies !== true && sin.keepCopiesFromFile === true ? { fromFile: 'yes' } : {}) } }));
      else findings.push(makeConvertFinding(dropCopies ? 'CONV-ROW-COPIES-DROPPED' : 'CONV-ROW-COPIES', { ...base, field: copies.column, lines: copies.copyLines, params }));
    }
    if (ownRows && ownRowsWritten > 0) {
      findings.push(makeConvertFinding('CONV-OWN-RECORDS', { ...base, params: { rows: ownRowsWritten, ...(sin.ownRecordsFromFile === true ? { fromFile: 'yes' } : {}) } }));
      methodSteps.push(`Sheet ${sheet.name} of ${fileName}: one occurrence per source row; occurrenceID = sample eventID + ':L' + line number in the source file`);
    }
    // The sums of the two warnings below are those of the archive: what the occurrences and measurements of THIS sheet really carry after the user's choices (rows taken once or dropped are
    // not there, a row whose quantity or weight is never written adds nothing), never a sum over the source rows.
    // (no sums while the kind of the numbers is not declared: nothing is written then, the declaration is asked first)
    // (no sums for a percent cover or an abundance class: adding percentages or classes up means nothing, and a class of 1 is no specimen)
    if (kind !== undefined && kind !== 'cover' && kind !== 'class' && (specimenCopies !== undefined || sameValue !== undefined || separated !== undefined)) {
      const quantityAt = new Map<number, number>();
      const weightAt = new Map<string, Map<number, number>>();
      for (const o of occurrences.slice(occurrencesBefore)) quantityAt.set(o.source.line, (quantityAt.get(o.source.line) ?? 0) + (kind === 'count' ? (o.individualCount ?? 0) : 0));
      // only what THIS sheet wrote (a second file may carry the same name), and a measurement is a weight only when its column is one of the sheet's biomass columns (a quantity declared as
      // biomass is written under the taxon column and is the quantity)
      const biomassHeaders = new Set(cols.biomass.map((x) => x.header));
      for (const m of measurements.slice(measurementsBefore)) {
        if (m.target.kind !== 'occurrence') continue;
        const v = Number(m.measurementValue);
        if (!Number.isFinite(v)) continue;
        if (m.role === 'biomass' && m.source.column !== undefined && biomassHeaders.has(m.source.column)) {
          const per = weightAt.get(m.source.column) ?? weightAt.set(m.source.column, new Map()).get(m.source.column)!;
          per.set(m.source.line, (per.get(m.source.line) ?? 0) + v);
        } else if (kind !== undefined && kind !== 'count' && m.role === kind) quantityAt.set(m.source.line, (quantityAt.get(m.source.line) ?? 0) + v);
      }
      if (specimenCopies !== undefined) {
        const written = specimenCopies.copyLines.filter((l) => quantityAt.has(l));
        let withCopies = 0;
        for (const v of quantityAt.values()) withCopies += v;
        const copiesSum = written.reduce((n, l) => n + (quantityAt.get(l) ?? 0), 0);
        if (written.length > 0) findings.push(makeConvertFinding('CONV-ROW-COPIES-SPECIMENS', { ...base, field: specimenCopies.column, lines: written, params: { count: written.length, withCopies: round(withCopies), withoutCopies: round(withCopies - copiesSum) } }));
      }
      // a key column that tells the rows of one sample apart (the leave-one-out pass): the same finding, naming the column; the sums are those of the archive as above. The quantity and a weight
      // that repeat across the same column are one finding (the weight beside the quantity, as the other warning does)
      const sepSums = (separated ?? []).map((sep) => {
        const at = sep.kind === 'quantity' ? quantityAt : (weightAt.get(sep.column) ?? new Map<number, number>());
        let groups = 0;
        let records = 0;
        let written = 0;
        let asTotal = 0;
        const lines: number[] = [];
        for (const g of sep.groups) {
          const there = g.lines.filter((l) => at.has(l));
          if (there.length < 2) continue;
          groups++;
          records += there.length;
          written += there.reduce((n, l) => n + (at.get(l) ?? 0), 0);
          asTotal += g.v;
          lines.push(...there);
        }
        return { by: sep.by, column: sep.column, groups, records, written, asTotal, lines };
      }).filter((x) => x.groups > 0);
      for (const by of [...new Set(sepSums.map((x) => x.by))]) {
        const [main, other] = sepSums.filter((x) => x.by === by);
        findings.push(
          makeConvertFinding('CONV-QUANTITY-SAME-IN-SAMPLE', {
            ...base,
            field: main.column,
            lines: [...new Set([...main.lines, ...(other?.lines ?? [])])].sort((x, y) => x - y),
            params: { groups: main.groups, records: main.records, written: round(main.written), asTotal: round(main.asTotal), column: main.column, by, ...(other === undefined ? {} : { alsoColumn: other.column, alsoWritten: round(other.written), alsoAsTotal: round(other.asTotal) }) },
          }),
        );
      }
      if (sameValue !== undefined) {
        const per = sameValue.detail.map((d) => {
          const at = d.kind === 'quantity' ? quantityAt : (weightAt.get(d.column) ?? new Map<number, number>());
          let groups = 0;
          let records = 0;
          let written = 0;
          let asTotal = 0;
          const lines: number[] = [];
          for (const g of d.groups) {
            const there = g.lines.filter((l) => at.has(l));
            if (there.length < 2) continue;
            groups++;
            records += there.length;
            written += there.reduce((n, l) => n + (at.get(l) ?? 0), 0);
            asTotal += g.v;
            lines.push(...there);
          }
          return { column: d.column, kind: d.kind, groups, records, written, asTotal, lines };
        }).filter((x) => x.groups > 0);
        if (per.length > 0) {
          const [main, other] = per;
          findings.push(
            makeConvertFinding('CONV-QUANTITY-SAME-IN-SAMPLE', {
              ...base,
              field: main.column,
              lines: [...new Set(per.flatMap((x) => x.lines))].sort((x, y) => x - y),
              params: {
                groups: main.groups,
                records: main.records,
                written: round(main.written),
                asTotal: round(main.asTotal),
                column: main.column,
                ...(other === undefined ? {} : { alsoColumn: other.column, alsoWritten: round(other.written), alsoAsTotal: round(other.asTotal) }),
                ...(main.kind === 'biomass' ? { weight: 'yes' } : {}),
              },
            }),
          );
        }
      }
    }
    for (const e of biomassUnitNone.entries()) findings.push(makeConvertFinding('CONV-BIOMASS-UNIT-UNCLEAR', { file: e.file, sheet: e.sheet, field: e.field, lines: e.lines, params: { count: e.lines.length, none: 'yes' } }));
    for (const u of biomassNoP06) findings.push(makeConvertFinding('CONV-UNIT-NO-P06', { ...base, params: { unit: u } }));
    for (const e of zeroBiomass.entries()) stats.zerosSkipped += e.lines.length;
    for (const e of zeroBiomass.entries()) findings.push(makeConvertFinding('CONV-ZERO-WITH-BIOMASS', { file: e.file, sheet: e.sheet, field: e.field, lines: e.lines, params: { count: e.lines.length } }));
    if (presenceSkipped > 0) {
      stats.zerosSkipped += presenceSkipped;
      findings.push(makeConvertFinding('CONV-ZERO-SKIPPED', { ...base, params: { count: presenceSkipped, marks: 'yes' } }));
    }
    if (zeros > 0) {
      stats.zerosSkipped += zeros;
      findings.push(makeConvertFinding('CONV-ZERO-SKIPPED', { ...base, params: { count: zeros } }));
    }
    // the OUTPUT of a long sheet, whoever wrote the sample codes: a sample event for almost every occurrence, and several of them at one station, date and depth, is one sample split into one event per taxon row
    if (sin.shape === 'long' && sin.profile === undefined && cols.taxonCell !== undefined) {
      const taxaByEvent = new Map<string, string[]>();
      const describedOnly = sin.sampleJoin?.descriptionOnly;
      const sheetSites = [...samples.values()].filter((a) => a.sheetKey === sheetKey && !(describedOnly?.has(a.source.line) === true)).map((a) => a.site);
      const parentOf = new Map(sheetSites.map((st) => [st.id, st.parentSample?.id ?? st.id]));
      for (const o of occurrences.slice(occurrencesBefore)) {
        const owner = parentOf.get(o.eventId) ?? o.eventId;
        const list = taxaByEvent.get(owner);
        const taxonKey = `${o.scientificName}|${o.lifeStage ?? ''}|${o.sex ?? ''}`;
        if (list) list.push(taxonKey);
        else taxaByEvent.set(owner, [taxonKey]);
      }
      const split = sampleSplitOf(sheetSites, occurrences.length - occurrencesBefore, (id) => taxaByEvent.get(id) ?? [], { taxonRows: taxonRowCount, distinctTaxa: distinctTaxaSeen.size, rowsOf: (id) => rowsPerEvent.get(id) ?? 0 });
      if (split !== undefined) findings.push(makeConvertFinding('CONV-SAMPLE-PER-ROW', { ...base, params: { events: split.events, occurrences: split.occurrences, ratio: split.ratio, shared: split.shared } }));
    }
    if (!device && [...samples.values()].some((a) => a.sheetKey === sheetKey)) findings.push(makeConvertFinding('CONV-DEVICE-MISSING', { ...base }));
    // every column the user gave a meaning that this conversion does not read, in this configuration, is said and has to be accepted: nothing is dropped silently
    const unexported = unreadColumns(sin, cols, specs, ownCount);
    if (unexported.length > 0) {
      findings.push(makeConvertFinding('CONV-COLUMN-NOT-EXPORTED', { ...base, params: { count: unexported.length, columns: unexported.join(', ') } }));
    }
    const vetoedHere = vetoedColumns(sin.file, sheet, sin.mapping, sin.handSet).map((v) => v.header.trim());
    const ignored = ignoredColumns(sin, cols, specs, unexported, ownCount, [...vetoedHere, ...attrNames]);
    if (ignored.chosen !== undefined) findings.push(makeConvertFinding('CONV-COLUMN-IGNORED', { ...base, params: ignored.chosen }));
    if (ignored.proposed !== undefined) findings.push(makeConvertFinding('CONV-COLUMN-IGNORED-PROPOSED', { ...base, params: ignored.proposed }));
    // a taxon ID chosen by hand on bare whole numbers under a header that is not an AphiaID header: written as given, and said
    if (cols.taxonId && !cols.taxonId.aphia && sin.shape === 'long' && looksLikeAphiaIds(sheet, cols.taxonId.index)) {
      findings.push(makeConvertFinding('CONV-NAMEID-APHIA-LIKE', { ...base, field: cols.taxonId.header, params: { column: stripTypeSuffix(cols.taxonId.header) } }));
    }
    pushAll(findings, dateOrder.trim(collector.findings()));
  }

  /* ---- the profile sheets (stage 6): each row is a level event under its station ---- */
  const profileSheets = input.sheets.filter((s) => s.profile !== undefined);
  const bioStationInfo = bioStationsOf(samples);
  const profile: ProfileContext = {
    samples,
    findings,
    measurements,
    nercStats,
    bioStations: new Set([...samples.values()].flatMap((a) => (a.site.stationCode === undefined ? [] : [stationEventId(a.site.cruiseCode, a.site.stationCode)]))),
    levels: new Map(),
    levelById: new Map(),
    stationSheets,
    ledger,
    inputIndexOf: (sin) => rawInput.sheets.indexOf(sin),
    levelDups: new Map(),
    flattenStation: opts.flatten?.station === true,
    sites: [],
    matched: new Set(),
    unmatched: new Set(),
    bioStationInfo,
    bioByBase: bioBases(bioStationInfo),
    matchedAt: new Map(),
  };
  for (const sin of profileSheets) readProfileSheet(sin, profile);
  readEmofSheets(emofInputs, { ledger, inputIndexOf: (sin) => rawInput.sheets.indexOf(sin), findings, measurements, occurrences, samples });
  // a matched profile station far from the biology station it sits under: said, naming both (the position of each is its first level / first sample that has one)
  {
    const far = new Map<string, { file: string; sheet: string; names: string[] }>();
    for (const [pid, at] of profile.matchedAt) {
      const bio = profile.bioStationInfo.get(at.bio);
      if (at.lat === undefined || at.lon === undefined || bio?.lat === undefined || bio.lon === undefined) continue;
      const km = greatCircleM(at.lat, at.lon, bio.lat, bio.lon) / 1000;
      if (km <= STATION_FAR_KM) continue;
      const k = `${at.file}\u0000${at.sheet}`;
      let e = far.get(k);
      if (!e) far.set(k, (e = { file: at.file, sheet: at.sheet, names: [] }));
      e.names.push(`${pid} <-> ${at.bio} (${Math.round(km)} km)`);
    }
    // the pairs that matched only because the user ticked the cast-number match: said in full, whatever their distance
    const cast = new Map<string, { file: string; sheet: string; names: string[] }>();
    for (const [pid, at] of profile.matchedAt) {
      if (at.via !== 'cast') continue;
      const k = `${at.file}\u0000${at.sheet}`;
      let e = cast.get(k);
      if (!e) cast.set(k, (e = { file: at.file, sheet: at.sheet, names: [] }));
      e.names.push(`${pid} <-> ${at.bio}`);
    }
    for (const e of cast.values()) findings.push(makeConvertFinding('CONV-PROFILE-STATION-CAST-MATCHED', { file: e.file, sheet: e.sheet, value: e.names[0], params: { count: e.names.length, names: e.names.join('; ') } }));
    for (const e of far.values()) findings.push(makeConvertFinding('CONV-PROFILE-STATION-FAR', { file: e.file, sheet: e.sheet, value: e.names[0], params: { count: e.names.length, names: e.names.join('; '), limit: STATION_FAR_KM } }));
  }

  // the date the person declared for a sheet with no date at all, set on its samples before the tree takes their dates
  const declaredDates = applyDeclaredDates(input.sheets, samples, opts.today, methodSteps, findings);

  /* ---- identifiers across the whole archive ---- */
  const tree = buildEventTree(
    [...[...samples.values()].map((a) => a.site), ...profile.sites],
    opts.flatten ? { flatten: opts.flatten } : {},
  );
  const events: EventRec[] = tree.events;
  // a column read for the events is "event" in the ledger only where the events that were written carry what it gives
  settleEventColumns(ledger, events, tree.cruiseText);
  findings.push(...positionNoneFindings(input.sheets, events));
  // one position declared for a sheet, applied: said once per sheet, with the samples it was written on
  for (const sin of input.sheets) {
    const declared = readDeclaredPosition(sin);
    // a profile sheet is not read by the loop that refuses the other declarations
    if (declared.kind === 'invalid' && sin.profile !== undefined) for (const r of declared.reasons) findings.push(makeConvertFinding('CONV-POSITION-DECLARED-INVALID', { file: sin.file.fileName, sheet: sin.sheet, params: { reason: r.reason } }));
    if (declared.kind !== 'ok') continue;
    const count = events.filter((e) => e.eventType === 'sample' && e.source !== undefined && e.source.file === sin.file.fileName && e.source.sheet === sin.sheet && e.georeferenceRemarks !== undefined).length;
    if (count === 0) continue;
    findings.push(makeConvertFinding('CONV-POSITION-DECLARED', { file: sin.file.fileName, sheet: sin.sheet, params: { ...declared.typed, count, ...(sin.declaredPositionFromFile === true ? { fromFile: 'yes' } : {}) } }));
  }
  for (const d of declaredDates) findings.push(makeConvertFinding('CONV-DATE-DECLARED', { file: d.sin.file.fileName, sheet: d.sin.sheet, params: { value: d.text, count: d.count, ...(d.long ? { long: 'yes' } : {}), ...(d.sin.declaredDateFromFile === true ? { fromFile: 'yes' } : {}) } }));
  const undated = undatedSheets(input.sheets, rawInput.sheets, events, samples);
  for (const u of undated) findings.push(makeConvertFinding('CONV-EVENT-DATE-MISSING', { file: u.file, sheet: u.sheet, lines: (u.describedLines ?? (u.resultsOnly?.lines ?? u.lines)).slice(0, MAX_FINDING_LINES), params: { count: u.samples, rows: u.lines.length, how: u.how, ...(u.whole ? { whole: 'yes' } : {}), ...(u.pivoted ? { pivoted: 'yes' } : {}), ...(u.turned ? { turned: 'yes' } : {}), ...(u.joined === undefined ? {} : { joined: 'yes', description: u.joined.sheet, ...(u.describedLines === undefined ? {} : { described: 'yes' }), ...(u.resultsOnly === undefined ? {} : u.describedLines === undefined ? { noRow: 'yes' } : { resultsOnly: u.resultsOnly.samples, resultsLineCount: u.resultsOnly.lines.length, resultsLines: formatLines(u.resultsOnly.lines.slice(0, MAX_FINDING_LINES), MAX_LINE_RANGES) }) }) } }));
  // a merged sheet is two sheets in the person's files: the ledger of the results sheet, and one for the description sheet that says which results sheets its lines were lent to
  {
    const parts = new Map<RawSheet, SheetLedger[]>();
    const placed: ({ ledger: SheetLedger } | { description: RawSheet })[] = [];
    for (const l of ledger) {
      const sin = l.inputIndex === undefined ? undefined : rawInput.sheets[l.inputIndex];
      const info = sin?.sampleJoin;
      if (info === undefined || sin === undefined || l.sheet !== sin.sheet || l.kind === 'not-used') {
        placed.push({ ledger: l });
        continue;
      }
      const list = parts.get(info.description.sheet) ?? [];
      parts.set(info.description.sheet, list);
      if (l.kind === 'not-read') {
        // (nothing of the merged sheet was read, so nothing of the description was)
        placed.push({ ledger: l }, { description: info.description.sheet });
        list.push(notReadLedger(info.description.file.fileName, info.description.sheet, l.inputIndex));
        continue;
      }
      const split = joinLedgers(l, info);
      placed.push({ ledger: split.results }, { description: info.description.sheet });
      list.push(split.description);
    }
    // each description ledger stands after the last results sheet it served
    const lastAt = new Map<RawSheet, number>();
    placed.forEach((x, i) => {
      if ('description' in x) lastAt.set(x.description, i);
    });
    const done: SheetLedger[] = [];
    placed.forEach((x, i) => {
      if ('ledger' in x) {
        done.push(x.ledger);
        return;
      }
      if (lastAt.get(x.description) !== i) return;
      const list = parts.get(x.description)!;
      const read = list.filter((p) => p.kind === 'description');
      done.push(read.length > 0 ? combineDescriptionLedgers(read) : list[0]);
    });
    ledger.splice(0, ledger.length, ...done);
  }
  // the cells the person answered "treat as missing" for were left empty before the sheet was read: each is a cell of its line that has no record, with its own reason
  for (const [index, cells] of missingCoded) {
    const sin = rawInput.sheets[index];
    // (a pivoted or turned sheet's ledger is kept in the lines of the file and names these cells itself)
    if (sin?.file.sheets.find((x) => x.name === sin.sheet)?.pivot !== undefined || sin?.file.sheets.find((x) => x.name === sin.sheet)?.turn !== undefined) continue;
    const l = ledger.find((x) => x.inputIndex === index && x.kind !== 'description' && x.sheet === sin?.sheet);
    if (l === undefined) continue;
    for (const c of cells) {
      let fate = l.lines.find((f) => f.line === c.line);
      if (fate === undefined) {
        fate = { line: c.line, fate: 'written' };
        l.lines.push(fate);
      }
      (fate.lostCells ??= []).push({ index: c.index, reason: 'missing-code' });
    }
    l.lines.sort((a, b) => a.line - b.line);
  }
  // A profile level is a leaf of the tree, and BioCheck needs a date and a position on every leaf AFTER inheritance (a child takes them from its parent only where it leaves them
  // empty, docs/research/qc-sources.md, stage 0, Item 2b). The row checks of the output tables do not always see a level without either, so it is checked here, in the sheet's terms.
  // A level takes them from its PARENT (its station; the cruise when the station level is flattened) and from nowhere further up: a station that has neither does not borrow the
  // whole cruise's date range and position for one cast, so such a level is said, not accepted because the cruise above happens to have both.
  if (profile.sites.length > 0) {
    const byId = new Map(events.map((e) => [e.id, e]));
    // With the station level flattened away there is no station to inherit from: the parent is the cruise, whose date range and midpoint are those of the whole cruise, so a level
    // with no date or position of its own is said then too (it never takes them from the cruise).
    const has = (e: EventRec, own: (x: EventRec) => boolean): boolean => {
      const parent = profile.flattenStation || e.parentId === undefined ? undefined : byId.get(e.parentId);
      return own(e) || (parent !== undefined && own(parent));
    };
    const gaps = new Map<string, { file: string; sheet: string; lines: number[]; position: boolean; date: boolean }>();
    for (const e of events) {
      if (e.eventType !== 'profile level' || e.source === undefined) continue;
      const position = !has(e, (x) => x.lat !== undefined && x.lon !== undefined);
      const date = !has(e, (x) => x.eventDate !== undefined);
      if (!position && !date) continue;
      const k = `${e.source.file}\u0000${e.source.sheet}`;
      let g = gaps.get(k);
      if (!g) gaps.set(k, (g = { file: e.source.file, sheet: e.source.sheet, lines: [], position: false, date: false }));
      g.lines.push(e.source.line);
      g.position ||= position;
      g.date ||= date;
    }
    for (const g of gaps.values()) {
      findings.push(makeConvertFinding('CONV-PROFILE-LEVEL-INCOMPLETE', { file: g.file, sheet: g.sheet, lines: g.lines, params: { count: g.lines.length, what: g.position && g.date ? 'date and position' : g.position ? 'position' : 'date' } }));
    }
  }
  // a sample code equal to a station or cruise eventID is the same eventID twice
  const kindOf = new Map<string, number>();
  for (const e of events) kindOf.set(e.id, (kindOf.get(e.id) ?? 0) + 1);
  for (const [id, n] of kindOf) {
    if (n < 2 || dups.has(id) || profile.levelDups.has(id)) continue;
    const a = samples.get(id);
    const lv = profile.levelById.get(id);
    if (lv && !a) {
      // a level whose ID is the ID of a station or cruise: said at the level's row, in the profile's terms
      profile.levelDups.set(id, { id, rows: [{ file: lv.file, sheet: lv.sheet, line: lv.line, via: lv.via }, { file: lv.file, sheet: lv.sheet, line: lv.line, via: 'station' }] });
      continue;
    }
    const d: Places = new Map();
    if (a) for (const l of a.lines) addPlace(d, a.source.file, a.source.sheet, l);
    dups.set(id, d);
  }
  // a level ID that repeats (two rows of one station with the same code, depth or pressure) or equals the ID of a sample, station or cruise: said at every sheet that has a row of it,
  // in the profile's terms. `used` names what each row's ID was made of, in line order; the text and the hint follow the KINDS that really collide (level: profile rows only;
  // level-other: a sample or a station is among them).
  for (const d of profile.levelDups.values()) {
    const byWhere = new Map<string, LevelRow[]>();
    for (const r of d.rows) {
      const k = `${r.file}\u0000${r.sheet}`;
      (byWhere.get(k) ?? byWhere.set(k, []).get(k)!).push(r);
    }
    const onlyLevels = d.rows.every((r) => r.via === 'code' || r.via === 'depth' || r.via === 'pressure' || r.via === 'seafloor');
    for (const rows of byWhere.values()) {
      const sorted = [...rows].sort((a, b) => a.line - b.line);
      const used = [...new Set(sorted.map((r) => r.via))];
      findings.push(
        makeConvertFinding('CONV-ID-DUPLICATE', {
          file: sorted[0].file,
          sheet: sorted[0].sheet,
          value: d.id,
          lines: sorted.map((r) => r.line),
          params: {
            kind: onlyLevels ? 'level' : 'level-other',
            count: 1,
            used: used.join(', '),
            hint: onlyLevels
              ? `Two profile rows of one station give the same level identifier (made of: ${used.join(', ')}). A depth and a pressure never give the same ID (the pressure's ends in "dbar"); a code and a depth can. Add a column with a code that is unique within the station, for example the cast and the bottle or scan together, and mark it as the sample code.`
              : `A level identifier is also the identifier of another event (made of: ${used.join(', ')}). Change the code of the profile rows, or the codes of the samples or stations that share it.`,
          },
        }),
      );
    }
  }
  for (const [id, places] of dups) {
    for (const w of places.values()) {
      const rep = replicateColumn(input.sheets, w.file, w.sheet, [[...w.lines]]);
      const ks = input.sheets.find((x) => x.file.fileName === w.file && x.sheet === w.sheet);
      const keyed = ks !== undefined && ks.profile === undefined && keyColumns(ks.sampleKey).length > 0 ? keyPrefixOf(ks.sampleKey as SampleKey, ks.file.kind, ks.file.fileName, ks.sheet) : undefined;
      findings.push(
        makeConvertFinding('CONV-ID-DUPLICATE', {
          file: w.file,
          sheet: w.sheet,
          value: id,
          lines: [...w.lines],
          params: { kind: 'event', count: 1, hint: 'Make the sample codes unique, or prefix the station eventID.', ...(rep === undefined ? {} : { column: rep.column }), ...(keyed === undefined ? {} : places.size === 1 ? { keySame: 'yes' } : { keyPrefix: keyed }) },
        }),
      );
    }
  }
  // a repeated total (CONV-QUANTITY-REPEATED) is the defect of those rows: the plain duplicate-identifier advice (give them an occurrenceID or a life stage) would write the inflated numbers
  const hiddenIds: string[] = [];
  if (repeatedAffected.size > 0) {
    for (const [id, places] of [...repeatedOcc]) {
      let touched = false;
      for (const [k, p] of [...places]) {
        const hide = repeatedAffected.get(k);
        if (hide === undefined) continue;
        for (const l of [...p.lines]) if (hide.has(l)) (p.lines.delete(l), (touched = true));
        if (p.lines.size === 0) places.delete(k);
      }
      if (touched) hiddenIds.push(id);
      if ([...places.values()].reduce((n, p) => n + p.lines.size, 0) < 2) repeatedOcc.delete(id);
    }
  }
  if (repeatedOcc.size > 0) {
    // one finding per file and sheet: the repeated IDs that stand there and the lines of each, whichever file the other copy is in
    const byWhere = new Map<string, { file: string; sheet: string; ids: string[]; lines: number[]; groups: number[][] }>();
    for (const [id, places] of repeatedOcc) {
      for (const [k, p] of places) {
        let w = byWhere.get(k);
        if (!w) byWhere.set(k, (w = { file: p.file, sheet: p.sheet, ids: [], lines: [], groups: [] }));
        w.ids.push(id);
        w.groups.push([...p.lines]);
        for (const l of p.lines) w.lines.push(l);
      }
    }
    for (const w of byWhere.values()) {
      const rep = w.lines.every((l) => separatedLines.get(`${w.file}\u0000${w.sheet}`)?.has(l)) ? undefined : replicateColumn(input.sheets, w.file, w.sheet, w.groups);
      const sin = input.sheets.find((x) => x.file.fileName === w.file && x.sheet === w.sheet);
      // a long sheet repeats an occurrenceID only for rows of the same sample (and replicate, when the sheet has that role) with the same taxon: said as that, with the number of rows
      // (not when the sheet gives the occurrenceIDs itself: then the repeated value is the user's, and no row is known to be the same sample and taxon)
      const userIds = sin?.mapping.columns.some((c) => c.role.kind === 'occurrenceId') === true;
      const sameTaxon = rep === undefined && sin?.shape === 'long' && sin.profile === undefined && !userIds;
      const hasReplicate = sin?.mapping.columns.some((c) => c.role.kind === 'replicate') === true;
      findings.push(
        makeConvertFinding('CONV-ID-DUPLICATE', {
          file: w.file,
          sheet: w.sheet,
          value: w.ids[0],
          lines: w.lines,
          params: {
            kind: 'occurrence',
            count: w.ids.length,
            hint: 'Two columns with the same header, or rows of one sample with the same taxon: rename one, or give the rows an occurrenceID or life stage column.',
            ...(rep === undefined ? {} : { column: rep.column, ...(rep.separated < rep.total ? { remaining: rep.total - rep.separated, separated: rep.separated } : {}) }),
            ...(rep === undefined && userIds && sin?.shape === 'long' ? { userId: 'yes' } : {}),
            ...(sin !== undefined && sin.profile === undefined && keyColumns(sin.sampleKey).length > 0 ? { keyAdvice: 'yes' } : {}),
            ...(sameTaxon ? { sameTaxon: 'yes', rows: w.groups[0]?.length ?? 2, ...(hasReplicate ? { replicate: 'yes' } : {}), ...(w.groups[0]?.every((l) => sameValueLines.get(`${w.file}\u0000${w.sheet}`)?.has(l)) ? { sameValue: 'yes' } : {}), ...(w.groups[0]?.every((l) => copyLikeLines.get(`${w.file}\u0000${w.sheet}`)?.has(l)) ? { copyLike: 'yes' } : {}) } : {}),
          },
        }),
      );
    }
  }

  /* ---- the WoRMS opt-in (stage 4): which names would be sent, and what the lookup that was made says ---- */
  const undecidedVerbatim = new Set(undecided.map((u) => u.verbatim));
  // The IDs the sheet gives each name, over ALL rows of every long sheet: a row with a zero count that is left out unless the list is declared full, a row
  // whose split is not approved yet (its proposed split names it) and any other row the conversion skips all count. "A name with a sheet ID on any row is never
  // sent" is therefore true of the sheet, not of what was written.
  const sheetIds = new Map<string, Set<string>>();
  for (const sin of input.sheets) {
    const sheet = sin.file.sheets.find((x) => x.name === sin.sheet);
    if (!sheet || sin.shape !== 'long' || sin.profile !== undefined) continue;
    const cols = colsOf(sin.mapping, sheet.header);
    if (!cols.taxonCell || !cols.taxonId) continue;
    for (const row of sheet.rows) {
      const verbatim = text(row.cells[cols.taxonCell.index]);
      const idText = text(row.cells[cols.taxonId.index]);
      if (verbatim === undefined || idText === undefined) continue;
      const id = sheetNameId(cols.taxonId, idText);
      if (id === undefined) continue;
      // under the name the row is written with: the approved split (which the user may have edited) or, while it is not approved, the proposed one.
      // Not also under the proposed name of an approved, edited split: that would keep an unrelated plain name out of the lookup.
      const name = splitOf(verbatim).scientificName;
      let ids = sheetIds.get(name);
      if (!ids) sheetIds.set(name, (ids = new Set()));
      ids.add(id);
    }
  }
  // per scientificName: how many written rows have a taxon ID from the sheet and how many have none. A name whose split is not approved yet is not final:
  // its rows are neither sent nor looked at (but its IDs are in sheetIds above, under the proposed name).
  const perName = new Map<string, { withId: number; without: number }>();
  for (const o of occurrences) {
    if (undecidedVerbatim.has(o.verbatimIdentification)) continue;
    let n = perName.get(o.scientificName);
    if (!n) perName.set(o.scientificName, (n = { withId: 0, without: 0 }));
    if (o.scientificNameId !== undefined) n.withId++;
    else n.without++;
  }
  // a name that has a sheet ID on ANY row is never sent and gets no WoRMS ID on its other rows: only a name with no sheet ID anywhere is looked up
  const toLookUp = new Set<string>();
  const incomplete: string[] = [];
  const conflicting: string[] = [];
  let withSheetId = 0;
  for (const [name, n] of perName) {
    const ids = sheetIds.get(name);
    // (a written row with a sheet ID counts as well: belt and braces for any way a row is named differently from the pre-pass)
    if (ids !== undefined || n.withId > 0) {
      withSheetId++;
      if (n.without > 0) incomplete.push(name);
    } else if (n.without > 0) toLookUp.add(name);
  }
  for (const [name, ids] of sheetIds) if (ids.size > 1 && perName.has(name)) conflicting.push(name);
  const whereName = { file: input.sheets[0]?.file.fileName ?? '', sheet: input.sheets[0]?.sheet ?? '' };
  // the names go whole into the params (the text shows the first few, the acceptance tick is for the whole set)
  const wholeList = (names: string[]): string => names.join(', ');
  if (incomplete.length > 0) findings.push(makeConvertFinding('CONV-NAMEID-INCOMPLETE', { ...whereName, value: incomplete[0], params: { count: incomplete.length, names: wholeList(incomplete) } }));
  if (conflicting.length > 0) findings.push(makeConvertFinding('CONV-NAMEID-CONFLICT', { ...whereName, value: conflicting[0], params: { count: conflicting.length, names: wholeList(conflicting) } }));
  const nameLookup = { names: [...toLookUp], withSheetId, applied: 0 };
  if (input.worms !== undefined) {
    const undecidedNames: string[] = [];
    const noMatch: string[] = [];
    const notMarine: string[] = [];
    for (const name of toLookUp) {
      const e = wormsEntry(input.worms, name);
      if (!e) continue;
      // an entry that is not a positive whole AphiaID, or whose own name is not a line of text, is no ID: the name stays undecided (and blocks) instead of writing something else
      if (e.state === 'undecided' || (e.state === 'id' && !validEntry(e))) undecidedNames.push(name);
      else if (e.state === 'none' && e.reason === 'no-match') noMatch.push(name);
      else if (e.state === 'id' && e.notMarine) notMarine.push(name);
    }
    // The ID goes to every occurrence of a looked-up name. scientificName is replaced ONLY when the user chose a result that is not an exact match (the entry carries
    // the chosen record's name): then the written name is the one the LSID belongs to, and verbatimIdentification still holds the sheet's text. The occurrenceID was
    // built from the sheet's text above and does not change. Each occurrence is looked at once, under the name it had before this loop.
    for (const o of occurrences) {
      if (o.scientificNameId !== undefined || !toLookUp.has(o.scientificName) || undecidedVerbatim.has(o.verbatimIdentification)) continue;
      const e = wormsEntry(input.worms, o.scientificName);
      if (e?.state === 'id' && validEntry(e)) {
        o.scientificNameId = wormsLsid(e.aphiaId);
        if (e.scientificName !== undefined) o.scientificName = e.scientificName;
        nameLookup.applied++;
      }
    }
    if (undecidedNames.length > 0) findings.push(makeConvertFinding('CONV-WORMS-UNDECIDED', { ...whereName, value: undecidedNames[0], params: { count: undecidedNames.length, names: wholeList(undecidedNames) } }));
    if (noMatch.length > 0) findings.push(makeConvertFinding('CONV-WORMS-NO-MATCH', { ...whereName, value: noMatch[0], params: { count: noMatch.length, names: wholeList(noMatch) } }));
    if (notMarine.length > 0) findings.push(makeConvertFinding('CONV-WORMS-NOT-MARINE', { ...whereName, value: notMarine[0], params: { count: notMarine.length, names: wholeList(notMarine) } }));
  }

  /*
   * The same taxon more than once in one sample, judged AFTER the lookup, so that two names of the sheet that came to the same taxon are caught: the key is the
   * scientificNameID when there is one (two spellings that resolve to the same AphiaID, "Calanus finmarchicus" and a typo the user resolved to it, share it), else the
   * written name. One rule for both cases (CONV-TAXON-SAME-EVENT); it names the sheet's own spellings, and nothing is ever summed. Only distinct occurrenceIDs
   * count here: the same ID twice is CONV-ID-DUPLICATE.
   */
  const sameTaxon = new Map<string, { file: string; sheet: string; name: string; refs: string[]; ids: Set<string>; lines: number[]; verbatim: string[] }>();
  for (const o of occurrences) {
    if (repeatedAffected.get(`${o.source.file}\u0000${o.source.sheet}`)?.has(o.source.line) || sameValueLines.get(`${o.source.file}\u0000${o.source.sheet}`)?.has(o.source.line)) continue;
    const key = JSON.stringify([o.eventId, o.scientificNameId !== undefined ? `id:${o.scientificNameId}` : `name:${o.scientificName}`, o.lifeStage ?? '', o.identificationQualifier ?? '', o.sex ?? '']);
    const g = sameTaxon.get(key);
    const ref = refOf.get(o) ?? `line ${o.source.line}`;
    if (g) {
      g.refs.push(ref);
      g.ids.add(o.id);
      g.lines.push(o.source.line);
      if (!g.verbatim.includes(o.verbatimIdentification)) g.verbatim.push(o.verbatimIdentification);
    } else sameTaxon.set(key, { file: o.source.file, sheet: o.source.sheet, name: o.scientificName, refs: [ref], ids: new Set([o.id]), lines: [o.source.line], verbatim: [o.verbatimIdentification] });
  }
  for (const g of sameTaxon.values()) {
    if (g.ids.size < 2) continue;
    findings.push(
      makeConvertFinding('CONV-TAXON-SAME-EVENT', {
        file: g.file,
        sheet: g.sheet,
        value: g.name,
        lines: g.lines,
        params: { count: g.ids.size, columns: g.refs.join(', '), names: g.verbatim.join(', ') },
      }),
    );
  }

  const farIds = new Set(
    findings
      .filter((f) => f.ruleId === 'CONV-PROFILE-STATION-FAR')
      .flatMap((f) => String(f.params.names ?? '').split('; '))
      .flatMap((pair) => pair.replace(/ \(\d+ km\)$/, '').split(' <-> ')),
  );
  pushAll(findings, stationFindingsOf(stationSheets, farIds));

  // An upload that has no taxon anywhere (a CTD or environmental file alone) would give an archive with no occurrence: OBIS publishes species records. Said here, in these words, instead
  // of letting the empty Occurrence table be reported as missing terms (validate.ts leaves an empty Occurrence table alone).
  const found = input.sheets.find((x) => x.file.sheets.some((sh) => sh.name === x.sheet));
  if (occurrences.length === 0 && found !== undefined && !taxaWaitForQuantity && !(envOnlySheets > 0 && otherSheets === 0)) {
    const first = found;
    // taxa that were there but all 0 and skipped (the full species list is not ticked) are another case from an upload with no taxon: its own text says what to tick
    // (the zeros case keeps its text and its sheet; only otherwise a sheet whose quantity column was blank in every taxon row is named)
    const zeros = stats.zerosSkipped > 0 && !fullList;
    const empty = zeros ? undefined : emptyQuantity[0];
    findings.push(
      makeConvertFinding('CONV-NO-OCCURRENCES', {
        file: empty?.file ?? first.file.fileName,
        sheet: empty?.sheet ?? first.sheet,
        params: zeros ? { zeros: 'yes' } : empty ? { variant: 'empty-quantity', column: empty.column, rows: empty.rows } : {},
      }),
    );
  }

  // a finding about a cell of a pivoted sheet names the line of the long sheet that cell came from, not the line of the pivoted row
  // (a finding about a cell the description sheet gave moves to that sheet first, onto the lines of its own file; the merge's own findings name the right sheet already)
  for (const sin of input.sheets) {
    if (sin.sampleJoin === undefined) continue;
    const moved = joinLines(findings, sin);
    findings.length = 0;
    pushAll(findings, moved);
  }
  for (const p of pivoted) {
    const moved = originalLines(findings, p.file, p.sheet);
    findings.length = 0;
    pushAll(findings, moved);
  }
  // a finding about a cell of a turned sheet names the line of its row name in the source (or the header line), and the source column of its sample
  for (const t of turnedSheets) {
    const moved = turnedLines(findings, t.file, t.sheet);
    findings.length = 0;
    pushAll(findings, moved);
  }
  // the judgement of the join itself (conflicts, rows without a description, ambiguous keys ...) goes in with the others, so that decideRows and `ok` see it (F1)
  // (those about a turned results sheet name turned lines too: the same remap)
  for (const sin of input.sheets) {
    if (sin.sampleJoin === undefined) continue;
    const own = turnedSheets.find((t) => t.file === sin.file.fileName && t.sheet.name === sin.sheet);
    pushAll(findings, own === undefined ? sin.sampleJoin.findings : turnedLines(sin.sampleJoin.findings, own.file, own.sheet));
  }

  // A -999 in a count cell is both a possible missing-value code and a negative count. While the column is unanswered the one question is ROW-MISSING-CODE (it has the answers: missing, or real values): the
  // negative count is not said a second time for the same cells. Answered "real values", the cell stays a negative count and CONV-NEGATIVE-QUANTITY says so; answered "missing", the cell is empty.
  {
    const asked = findings.filter((f) => f.ruleId === 'ROW-MISSING-CODE');
    if (asked.length > 0) {
      const kept: Finding[] = [];
      for (const f of findings) {
        const q = f.ruleId === 'CONV-NEGATIVE-QUANTITY' ? asked.find((a) => a.file === f.file && a.sheet === f.sheet && a.field === f.field) : undefined;
        if (q === undefined || f.lines === undefined) {
          kept.push(f);
          continue;
        }
        const codeLines = new Set(q.lines ?? []);
        const left = f.lines.filter((l) => !codeLines.has(l));
        if (left.length > 0) kept.push({ ...f, lines: left, params: { ...f.params, count: left.length } });
      }
      findings.length = 0;
      pushAll(findings, kept);
    }
  }

  // Nothing disappears (notWritten.ts): a row the converter could not place blocks until someone decides; a row the user left out is said, and the rule that blocked on its own for it gives way
  const once = nameOnce(onceDateOrder(findings));
  findings.length = 0;
  pushAll(findings, once);
  if ((rawInput.oldCompanionAnswers ?? 0) > 0) findings.push(makeConvertFinding('CONV-COMPANION-OLD', { params: { count: rawInput.oldCompanionAnswers as number } }));
  const decision = decideRows(ledger, rawInput.sheets, findings);
  if (decision.suppress.length > 0) {
    const kept = findings.filter((f) => !decision.suppress.some((x) => x.ruleId === f.ruleId && x.file === f.file && x.sheet === f.sheet));
    findings.length = 0;
    pushAll(findings, kept);
  }
  pushAll(findings, decision.findings);

  const blocking = findings.filter((f) => f.severity === 'error');
  return {
    ok: blocking.length === 0,
    findings,
    blocking,
    events,
    occurrences,
    measurements,
    tree: tree.summary,
    splits,
    nameLookup,
    cruiseText: tree.cruiseText,
    ledger,
    ...(keyReports.length > 0 ? { keys: keyReports } : {}),
    leftOut: decision.leftOut,
    methodSteps,
    ...(undated.length === 0 ? {} : { undatedEventIds: undated.flatMap((u) => u.eventIds) }),
    undated,
    textTotals,
    // every repeated occurrenceID the report above named (the finding itself carries only one example), so the output table's check can tell whether it says more (validate.ts)
    ...(repeatedOcc.size > 0 || hiddenIds.length > 0 ? { repeatedOccurrenceIds: [...new Set([...repeatedOcc.keys(), ...hiddenIds])] } : {}),
    profile: {
      sheets: profileSheets.length,
      levels: profile.sites.length,
      stationsMatched: profile.matched.size,
      stationsUnmatched: profile.unmatched.size,
      unmatched: [...profile.unmatched].slice(0, UNMATCHED_SHOWN),
    },
    stats: { samples: samples.size, levels: profile.sites.length, occurrences: occurrences.length, present: stats.present, absent: stats.absent, zerosSkipped: stats.zerosSkipped, naSkipped: stats.naSkipped, blankKept: stats.blankKept, textCells: stats.textCells, measurements: measurements.length, nerc: nercStats },
  };
}

