// SPDX-License-Identifier: AGPL-3.0-or-later
// Based on Abyssal Claims — © 2026 Michal Mazurowski — https://something-rare.com
import type { RuleDoc } from './types';

/** ROW-SIGN-MIRROR, checked against src/core/checks/signMirror.ts. */
export const DOCS: Readonly<Record<string, RuleDoc>> = {
  'ROW-SIGN-MIRROR': {
    checks:
      'A few positions of a sheet are the mirror image of many others in the sign of the longitude or of the latitude, and nothing else of the sheet lies near them. That is the mark of a minus sign that was lost or added in some rows, found without a station name.',
    fires:
      'Per sheet and per axis, on the rows with a position. A position is a candidate when its mirror (longitude: the same latitude and the opposite longitude; latitude: the opposite latitude and the same longitude) lies within 10 km of another position of the opposite sign. Longitude is looked at only between 1 and 175 degrees from the prime meridian, where both signs are real near 0 and 180; latitude from 1 degree. Close candidates are reported when no other position of the same sign lies within 300 km (a regular grid at plus and minus 30 degrees stays silent), they hold at most one third of the rows of both groups, and the mirrored group has at least two rows. 300 km, 10 km and one third are limits of this tool. Lines ROW-STATION-MOVED already explains by a sign are not repeated. No value is changed.',
    example:
      'A sheet without a station column has 36 rows at 19.47 N 120.03 W and 11 rows at 19.47 N 120.00 E. The 11 rows are reported as the mirror image of the 36.',
    action:
      'Check the sign in the source and correct those rows, or leave them if both places are real. In /convert this finding does not block the export, but it needs your acceptance, one tick for the rule.',
  },
};
