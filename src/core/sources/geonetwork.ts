// SPDX-License-Identifier: AGPL-3.0-or-later
// Based on Abyssal Claims — © 2026 Michal Mazurowski — https://something-rare.com
import { parseIsoRecord } from '../metadata/iso19115-3';
import type { Finding, LoadedRecord, MetadataRecord } from '../types';
import { allowed, decodeUtf8, hasDataExtension, hostNotAllowed, inaccessible, isArrayFormat, noTableFinding, ok2xx, attempt } from './common';
import { hostOf, type Fetcher } from './fetcher';
import { pushAll } from '../util/arrays';

export function geonetworkRecordUrl(host: string, uuid: string): string {
  return `https://${host}/geonetwork/srv/api/records/${uuid}/formatters/xml`;
}

// OPeNDAP service suffixes that describe a dataset instead of delivering it.
const OPENDAP_SERVICE = /\.(html?|das|dds|dods|ddx|info|ver|help)$/i;
const OPENDAP_CSV = '/opendap/data/csv/';

function fileNameOf(u: URL): string {
  let last = u.pathname.split('/').filter(Boolean).pop() ?? 'data';
  try {
    last = decodeURIComponent(last);
  } catch {
    // keep the raw segment
  }
  return hasDataExtension(last) ? last : `${last}.csv`;
}

/** A distribution link that delivers a table: data extension, or an OPeNDAP CSV path. Landing pages and DOIs are not. */
function dataLink(link: { url: string; protocol?: string }): URL | undefined {
  if (link.url.trim() === '') return undefined;
  if (link.protocol?.toUpperCase() === 'DOI') return undefined;
  let u: URL;
  try {
    u = new URL(link.url.trim());
  } catch {
    return undefined;
  }
  if (u.hostname.toLowerCase() === 'doi.org' || u.hostname.toLowerCase() === 'dx.doi.org') return undefined;
  if (OPENDAP_SERVICE.test(u.pathname)) return undefined;
  if (hasDataExtension(u.pathname) || u.pathname.includes(OPENDAP_CSV)) return u;
  return undefined;
}

/**
 * A link to data the tool does not read: a NetCDF/HDF/GRIB file (also ".nc.file" from THREDDS/Hyrax) or an OPeNDAP service, by its
 * extension, its protocol (WWW:DOWNLOAD:NetCDF, ...--opendap) or an /opendap/ path. Returns the name to show; nothing is downloaded.
 */
function unreadDataName(link: { url: string; protocol?: string }): string | undefined {
  let u: URL;
  try {
    u = new URL(link.url.trim());
  } catch {
    return undefined;
  }
  const protocol = link.protocol ?? '';
  const segments = u.pathname.split('/').filter(Boolean);
  const last = segments[segments.length - 1] ?? '';
  if (isArrayFormat(last) || (/netcdf|hdf|grib/i.test(protocol) && last !== '')) return last.replace(/\.file$/i, '');
  if (/opendap/i.test(protocol) || /\/opendap\//i.test(u.pathname)) {
    // A dataset (ctd_01.nc.das -> ctd_01.nc) or, for a directory listing (contents.html, catalog.html), the directory.
    const dataset = last.replace(OPENDAP_SERVICE, '');
    const name = dataset === '' || /^(contents|catalog)$/i.test(dataset) ? segments[segments.length - 2] : dataset;
    return `${name ?? u.hostname} (OPeNDAP)`;
  }
  return undefined;
}

function dataFiles(links: MetadataRecord['distributionLinks'], label: string): { files: LoadedRecord['files']; findings: Finding[]; unread: string[] } {
  const files: LoadedRecord['files'] = [];
  const findings: Finding[] = [];
  const unread: string[] = [];
  const seenUrls = new Set<string>();
  const seenHosts = new Set<string>();
  for (const link of links) {
    const u = dataLink(link);
    if (!u) {
      const name = link.protocol?.toUpperCase() === 'DOI' ? undefined : unreadDataName(link);
      if (name !== undefined && !unread.includes(name)) unread.push(name);
      continue;
    }
    const url = u.href;
    if (seenUrls.has(url)) continue;
    seenUrls.add(url);
    if (!allowed(url)) {
      const host = hostOf(url);
      if (!seenHosts.has(host)) {
        seenHosts.add(host);
        findings.push(hostNotAllowed(label, url));
      }
      continue;
    }
    files.push({ name: fileNameOf(u), url });
  }
  return { files, findings, unread };
}

/**
 * GeoNetwork record as ISO 19139 or ISO 19115-3 XML. `known` is the DataCite record that led here (kept when the record is
 * not readable). An unpublished record answers 403; a sign-in page answers 200 HTML: both are "inaccessible".
 */
export async function loadGeoNetwork(host: string, uuid: string, fetcher: Fetcher, known?: MetadataRecord): Promise<LoadedRecord> {
  const label = `GeoNetwork ${uuid}`;
  const out: LoadedRecord = { label, kind: 'geonetwork', metadata: known ? [known] : [], files: [], findings: [] };
  const url = geonetworkRecordUrl(host, uuid);
  if (!allowed(url)) return { ...out, findings: [hostNotAllowed(label, url)] };

  const r = await attempt(label, () => fetcher.get(url, 'application/xml'));
  if ('finding' in r) return { ...out, findings: [r.finding] };
  if (!ok2xx(r.ok)) return { ...out, findings: [inaccessible(label, r.ok.status, host)] };

  let iso: MetadataRecord;
  try {
    iso = parseIsoRecord(decodeUtf8(r.ok.bytes), label);
  } catch {
    return { ...out, findings: [inaccessible(label, r.ok.status, host, 'response is not an ISO 19139 or 19115-3 record (sign-in page?)')] };
  }
  out.metadata = known ? [iso, known] : [iso];
  const { files, findings, unread } = dataFiles(iso.distributionLinks, label);
  out.files = files;
  pushAll(out.findings, findings);
  // No table read: data only in NetCDF / OPeNDAP is said as such (IN-DATA-FORMAT-NOT-READ), never as "only PDFs" (IN-NO-DATA-FILE).
  // A record that also has a table says nothing more: its OPeNDAP form is usually the same data.
  if (files.length === 0 && (findings.length === 0 || unread.length > 0)) out.findings.push(noTableFinding(label, [], unread));
  return out;
}
