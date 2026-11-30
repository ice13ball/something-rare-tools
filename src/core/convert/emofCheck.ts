// SPDX-License-Identifier: AGPL-3.0-or-later
// Based on Abyssal Claims — © 2026 Michal Mazurowski — https://something-rare.com
// What an eMoF reading writes as given and says so: a measurementValue shaped like a number that is not one, and a row whose event is not the event of the occurrence it names.
import { parseNumber } from '../values/numbers';
import { makeConvertFinding } from '../rules/convert';
import type { Finding, RawCell } from '../types';

/** Text that looks like a number with a decimal comma, thousands separators or a bound ("1,25", "1.234,5", "<0,5", "1 234"), and not a plain word, a date or a code. */
const NUMBER_SHAPED = /^[<>≤≥~]?\s*[+-]?\d[\d.,'  ]*$/;

/** True when a cell is number-shaped text the converter does not turn into a number. */
export function isNumberShapedText(raw: RawCell, decimalComma: boolean): boolean {
  if (typeof raw !== 'string') return false;
  const t = raw.trim();
  if (!NUMBER_SHAPED.test(t)) return false;
  return parseNumber(raw, decimalComma).status === 'non-numeric';
}

export class EmofSayings {
  private notNumber: { line: number; value: string }[] = [];
  private differs: number[] = [];
  constructor(private readonly file: string, private readonly sheet: string) {}
  value(line: number, raw: RawCell | undefined, decimalComma: boolean): void {
    if (raw !== undefined && isNumberShapedText(raw, decimalComma)) this.notNumber.push({ line, value: String(raw).trim() });
  }
  eventDiffers(line: number): void {
    this.differs.push(line);
  }
  into(findings: Finding[]): void {
    if (this.differs.length > 0) {
      findings.push(makeConvertFinding('CONV-EMOF-EVENT-DIFFERS', { file: this.file, sheet: this.sheet, lines: this.differs, params: { count: this.differs.length } }));
    }
    if (this.notNumber.length > 0) {
      const values = [...new Set(this.notNumber.map((x) => x.value))].slice(0, 5).join(', ');
      findings.push(makeConvertFinding('CONV-EMOF-VALUE-NOT-NUMBER', { file: this.file, sheet: this.sheet, lines: this.notNumber.map((x) => x.line), value: values, params: { count: this.notNumber.length } }));
    }
  }
}
