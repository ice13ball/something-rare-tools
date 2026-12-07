// SPDX-License-Identifier: AGPL-3.0-or-later
// Based on Abyssal Claims — © 2026 Michal Mazurowski — https://something-rare.com
// A record whose data are only in NetCDF / OPeNDAP says so (IN-DATA-FORMAT-NOT-READ) instead of "no data file, only PDFs".
// Invented records only.
import { describe, expect, it } from 'vitest';
import { loadRecord } from '../../src/core/sources';
import { isArrayFormat } from '../../src/core/sources/common';
import { renderPlain } from '../../src/core/report';
import { LANGS } from '../../src/core/types';
import { MapFetcher } from './mapFetcher';

const UUID = '00000000-0000-4000-8000-000000000002';
const GN = `https://geonetwork.iopan.pl/geonetwork/srv/api/records/${UUID}/formatters/xml`;
const ids = (r: { findings: { ruleId: string }[] }) => r.findings.map((f) => f.ruleId);

const link = (url: string, protocol?: string, fn?: string) =>
  `<gmd:onLine><gmd:CI_OnlineResource><gmd:linkage><gmd:URL>${url}</gmd:URL></gmd:linkage>` +
  (protocol ? `<gmd:protocol><gco:CharacterString>${protocol}</gco:CharacterString></gmd:protocol>` : '') +
  (fn ? `<gmd:function><gmd:CI_OnLineFunctionCode codeListValue="${fn}"/></gmd:function>` : '') +
  `</gmd:CI_OnlineResource></gmd:onLine>`;

const isoWith = (links: string[]) => `<?xml version="1.0" encoding="UTF-8"?>
<gmd:MD_Metadata xmlns:gmd="http://www.isotc211.org/2005/gmd" xmlns:gco="http://www.isotc211.org/2005/gco">
  <gmd:identificationInfo><gmd:MD_DataIdentification>
    <gmd:citation><gmd:CI_Citation><gmd:title><gco:CharacterString>Invented float record</gco:CharacterString></gmd:title></gmd:CI_Citation></gmd:citation>
    <gmd:abstract><gco:CharacterString>Invented abstract.</gco:CharacterString></gmd:abstract>
  </gmd:MD_DataIdentification></gmd:identificationInfo>
  <gmd:distributionInfo><gmd:MD_Distribution><gmd:transferOptions><gmd:MD_DigitalTransferOptions>
    ${links.join('\n    ')}
  </gmd:MD_DigitalTransferOptions></gmd:transferOptions></gmd:MD_Distribution></gmd:distributionInfo>
</gmd:MD_Metadata>`;

const loadGn = async (links: string[]) => {
  const f = new MapFetcher({ [GN]: { body: isoWith(links) } });
  const rec = await loadRecord({ kind: 'geonetwork', host: 'geonetwork.iopan.pl', uuid: UUID }, f);
  return { rec, calls: f.calls };
};

describe('IN-DATA-FORMAT-NOT-READ — GeoNetwork', () => {
  const FLOAT = 'https://data.example.org/opendap/nc/Invented_Floats/0000001';
  const floatLinks = [
    link(`${FLOAT}/contents.html`, 'WWW:LINK-1.0-http--opendap', 'search'),
    link(`${FLOAT}/0000001_meta.nc.file`, 'WWW:DOWNLOAD:NetCDF', 'download'),
    link('https://doi.org/10.0000/invented-float', 'DOI'),
  ];

  it('an OPeNDAP directory and a .nc.file download: the data are named as not read, no "only PDFs" error, nothing downloaded', async () => {
    const { rec, calls } = await loadGn(floatLinks);
    expect(ids(rec)).not.toContain('IN-NO-DATA-FILE');
    expect(ids(rec)).not.toContain('IN-HOST-NOT-ALLOWED');
    const fnd = rec.findings.find((x) => x.ruleId === 'IN-DATA-FORMAT-NOT-READ')!;
    expect(fnd.severity).toBe('warning');
    expect(fnd.params).toEqual({ files: '0000001 (OPeNDAP), 0000001_meta.nc' });
    expect(fnd.file).toBe(rec.label);
    expect(rec.files).toEqual([]);
    expect(calls).toEqual([GN]);
  });

  it('the text names the format and says nothing was checked, in all four languages, and never speaks of PDFs', async () => {
    const { rec } = await loadGn(floatLinks);
    const fnd = rec.findings.find((x) => x.ruleId === 'IN-DATA-FORMAT-NOT-READ')!;
    for (const lang of LANGS) {
      const text = renderPlain(fnd, lang);
      expect(text, lang).toContain('NetCDF');
      expect(text, lang).toContain('0000001_meta.nc');
      expect(text, lang).not.toMatch(/PDF/);
      expect(text, lang).not.toContain('{files}');
    }
    expect(renderPlain(fnd, 'en')).toContain('No data were checked');
    expect(renderPlain(fnd, 'pl')).toContain('Nie sprawdzono żadnych danych');
  });

  it('a NetCDF link known only by its protocol, or an OPeNDAP path without a protocol, counts too', async () => {
    const { rec } = await loadGn([
      link('https://data.example.org/files/grid_2020', 'WWW:DOWNLOAD:NetCDF'),
      link('https://data.example.org/opendap/hyrax/cruise7/ctd_01.nc.das'),
    ]);
    expect(rec.findings.find((x) => x.ruleId === 'IN-DATA-FORMAT-NOT-READ')!.params).toEqual({ files: 'grid_2020, ctd_01.nc (OPeNDAP)' });
  });

  it('a record with only a PDF and a landing page keeps the IN-NO-DATA-FILE error', async () => {
    const { rec } = await loadGn([
      link('https://data.example.org/files/cruise_report.pdf', 'WWW:DOWNLOAD-1.0-http--download'),
      link('https://data.example.org/project/page', 'WWW:LINK-1.0-http--link'),
    ]);
    expect(ids(rec)).not.toContain('IN-DATA-FORMAT-NOT-READ');
    const fnd = rec.findings.find((x) => x.ruleId === 'IN-NO-DATA-FILE')!;
    expect(fnd.severity).toBe('error');
  });

  it('a record with a CSV table besides an OPeNDAP service reads the table and adds no finding about the service', async () => {
    const { rec } = await loadGn([
      link('https://opendap.iopan.pl/opendap/data/csv/Invented/table_one.csv'),
      link(`${FLOAT}/contents.html`, 'WWW:LINK-1.0-http--opendap'),
    ]);
    expect(rec.files.map((f) => f.name)).toEqual(['table_one.csv']);
    expect(ids(rec)).not.toContain('IN-DATA-FORMAT-NOT-READ');
    expect(ids(rec)).not.toContain('IN-NO-DATA-FILE');
  });
});

describe('IN-DATA-FORMAT-NOT-READ — Zenodo', () => {
  const Z = 'https://zenodo.org/api/records/2000009';
  const zenodo = (files: string[]) =>
    JSON.stringify({ id: 2000009, recid: '2000009', doi: '10.0000/zenodo.2000009', metadata: { title: 'Invented', license: { id: 'cc-by-4.0' } }, files: files.map((key) => ({ key, size: 100 })) });

  it('only a PDF -> IN-NO-DATA-FILE (error) as before', async () => {
    const rec = await loadRecord({ kind: 'zenodo', id: '2000009' }, new MapFetcher({ [Z]: { body: zenodo(['report.pdf']) } }));
    expect(rec.findings.find((x) => x.ruleId === 'IN-NO-DATA-FILE')!.params).toEqual({ files: 'report.pdf' });
    expect(ids(rec)).not.toContain('IN-DATA-FORMAT-NOT-READ');
  });
});

describe('isArrayFormat', () => {
  it.each(['a.nc', 'A.NC4', 'b.h5', 'c.hdf5', 'd.grib2', 'e.zarr', 'f.nc.file', 'g.cdf'])('%s is an array format', (n) => expect(isArrayFormat(n)).toBe(true));
  it.each(['a.csv', 'nc', 'report.pdf', 'a.file', 'notes.nc.txt'])('%s is not', (n) => expect(isArrayFormat(n)).toBe(false));
});
