// SPDX-License-Identifier: AGPL-3.0-or-later
// Based on Abyssal Claims — © 2026 Michal Mazurowski — https://something-rare.com

/**
 * Whole headers (after headerKey) that name the sample code of a row: PANGAEA's "Sample label (Multinet number)" and "Sample code/label"
 * (the bracket text after the name is cut off before the match), the joined spellings, and the German "Nr. der Probe", "Probennummer",
 * "Proben-Nr.", "Probe Nr.", "Proben-ID". ONE list for /check (recognize/columns.ts) and /convert (convert/recognize.ts), so they cannot drift.
 */
export const SAMPLE_CODE_NAME = /^(sample label|sample code|sample code label|sample name|sample id|sample number|nr der probe|probennummer|proben nr|probe nr|proben id|sampleid|samplecode|samplename|samplenumber|sampleno)$/;
