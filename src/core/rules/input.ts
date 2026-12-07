// SPDX-License-Identifier: AGPL-3.0-or-later
// Based on Abyssal Claims — © 2026 Michal Mazurowski — https://something-rare.com
import { CITE } from './citations';
import type { RuleSpec } from './spec';

/*
 * Input rules (category 'input'): problems getting or reading a file or record.
 * Generic fields always available to templates: file, sheet, lines, field, value.
 * Declared params per rule (the checks MUST pass exactly these):
 *   IN-NO-DATA-FILE         files    names of the files found in the record, comma-separated
 *   IN-DATA-FORMAT-NOT-READ files    data files or services of the record in a format not read (NetCDF, OPeNDAP ...), comma-separated
 *   IN-RECORD-INACCESSIBLE  status, host     HTTP status (number) and host of the record
 *   IN-HOST-NOT-ALLOWED     host
 *   IN-FETCH-BLOCKED        host
 *   IN-FETCH-INTERRUPTED    host     a download from a listed IPT server timed out or was cut off
 *   IN-ARCHIVE-TOO-LARGE    host, mb  the proxy refused an archive above its size limit
 *   IN-ARCHIVE-DAILY-BUDGET host     this IP address has used the proxy's daily budget for archive downloads
 *   IN-ARCHIVE-BUSY         host     more archive downloads at once from this IP address than the proxy allows (2)
 *   IN-IPT-HOST-NOT-LISTED  host     a GBIF/OBIS archive lives on a server that is not on the static list (config/ipt.ts)
 *   IN-NO-DWC-ARCHIVE       registry  GBIF or OBIS knows the dataset but lists no Darwin Core Archive for it
 *   IN-FILE-HELD-BACK       host     a file the source holds back (restricted access or an embargo): not downloaded, not checked
 *   IN-FILE-TOO-LARGE       mb       a file above the size read from a link (config/dataverse.ts LINKED_FILE_MAX_BYTES): not downloaded, not checked
 *   IN-FILES-NOT-READ       files    files of a linked dataset in a format the tool does not read (zip, NetCDF, ...), documents and images left out: the names
 *   IN-DATAVERSE-FILES      host, version   which version of a Dataverse dataset was read; optional none = 'yes' when no data file is read; optional original / converted (names) say in which form its converted tables were read; value = the same in English
 *   IN-FILE-UNREADABLE      files    no input file could be read at all (a damaged workbook, ...): the names, comma-separated
 *   IN-LAYOUT-UNSUPPORTED   reason, reasons   English phrase from LayoutPlan.unsupported; JSON of LayoutPlan.unsupportedReasons (codes, rendered per language by renderPlain)
 *   IN-ENCODING-FALLBACK    encoding 'windows-1250' | 'iso-8859-2'   raised only when the 8-bit readings all agree (the bytes read alike in windows-1250, ISO-8859-2 and windows-1252)
 *   IN-ENCODING-AMBIGUOUS   encoding, readings, count   the bytes are not UTF-8 and read differently in 2 or more of windows-1250, ISO-8859-2, windows-1252; encoding = the one used (windows-1250 | iso-8859-2), readings = 'windows-1250, ISO-8859-2: Krřyer, Sčvre; windows-1252: Krøyer, Sèvre' (code pages that read alike share a reading; up to three differing words each), count = number of readings
 *   IN-DECIMAL-COMMA        (none)
 *   IN-DECIMAL-AMBIGUOUS    column, index, count, asDecimal, asThousands (+ optional thousandsSeen = the first cell of the column written with comma thousands groups, e.g. 1,250,000; it does not settle the column)   a column of a decimal-comma file whose every comma value has exactly three digits after the comma; value = the first such cell; lines = every comma cell of the column (the cells count counts)
 *   IN-HEADER-SHORT         header, count, rows, width, extra, range   header names, rows with the modal field count, data rows, that count, names missing, the added columns' numbers ('48' or '48…49'); file + sheet
 *   IN-HEADER-UNITS-READ    count, example    columns that got a unit from the row under the header (at least 1; the row's line is in `lines`), and the first of them as it now reads ('a [h]'); file + sheet
 *   IN-HEADER-UNITS-NAMED   (none)   a row of units under a header whose names all carry their units already: not a data row (the row's line is in `lines`); file + sheet
 *   IN-PERCENT-READ         column, count, stored, shown   a column of an Excel sheet whose numeric cells have a percent number format and were read as shown (count cells; the first stored 0.95 read as 95); lines = the first such cell; file + sheet
 *   IN-COLUMN-NO-HEADER     column, count   a column of an Excel sheet with values right of the last named header cell: its letter, the rows with a value (lines); read as an unnamed column; file + sheet
 *   IN-DATE1904             (none)
 *   IN-PANGAEA-EVENT-USED   columns, events, count   a PANGAEA table without position/date columns got Latitude, Longitude and/or Date/Time from its Event(s) header block (columns = the names added, events = how many events the block lists, count = rows filled)
 *   IN-PANGAEA-EVENT-NOT-USED events    the block was not used; optional several (= events) = several events and no Event column to match them, track = the one event's position is a track
 *   IN-PANGAEA-EVENT-UNMATCHED count    rows (lines) whose Event cell matches no event of the block that has a position or date: nothing borrowed
 *   IN-DWCA-NOT-ARCHIVE     (none)
 *   IN-DWCA-UNSUPPORTED-CORE core    local name of the core rowType (e.g. Taxon), or the raw rowType when it has none
 *   IN-DWCA-UNREADABLE      reason   language-neutral code (ZIP-ENCRYPTED, ZIP-BOMB, DWCA-META-INVALID, ...)
 *   IN-DWCA-PARTIAL         read, total    rows read / rows in the core file
 *   IN-DWCA-VERSION         title, version, core   dataset title, 'v1.0, 2025-09-17' (or n/a), core type
 *   IN-DWCA-EVENT-CORE      occurrences    rows of the Occurrence extension
 */
export const INPUT_RULES: readonly RuleSpec[] = [
  {
    id: 'IN-NO-DATA-FILE',
    category: 'input',
    severity: 'error',
    exportPolicy: 'block',
    params: ['files'],
    plain: {
      pl: `Ten rekord nie zawiera pliku z danymi, tylko inne pliki (np. PDF). Dodaj tabelę jako CSV lub Excel albo przeciągnij tutaj własny plik.`,
      en: `This record contains no data file, only other files (such as PDFs). Add the table as CSV or Excel, or drop your own file here.`,
      de: `Dieser Eintrag enthält keine Datendatei, nur andere Dateien (z. B. PDFs). Fügen Sie die Tabelle als CSV oder Excel hinzu oder ziehen Sie Ihre eigene Datei hierher.`,
      fr: `Cette notice ne contient aucun fichier de données, seulement d'autres fichiers (par ex. des PDF). Ajoutez le tableau en CSV ou Excel, ou déposez votre propre fichier ici.`,
    },
    technical: `{file}: no data file (csv, tsv, txt, tab, xlsx, xls, ods) among the record files: {files}.`,
  },
  {
    id: 'IN-DATA-FORMAT-NOT-READ',
    category: 'input',
    severity: 'warning',
    exportPolicy: 'show',
    params: ['files'],
    plain: {
      pl: `Dane tego rekordu są w formacie, którego narzędzie nie czyta (np. NetCDF albo usługa OPeNDAP): {files}. Nie sprawdzono żadnych danych, tylko opis rekordu. Aby sprawdzić dane, zapisz tabelę jako CSV albo Excel i przeciągnij ją tutaj.`,
      en: `The data of this record are in a format the tool does not read (such as NetCDF or an OPeNDAP service): {files}. No data were checked, only the description of the record. To check the data, save the table as CSV or Excel and drop it here.`,
      de: `Die Daten dieses Eintrags liegen in einem Format vor, das das Werkzeug nicht liest (z. B. NetCDF oder ein OPeNDAP-Dienst): {files}. Es wurden keine Daten geprüft, nur die Beschreibung des Eintrags. Um die Daten zu prüfen, speichern Sie die Tabelle als CSV oder Excel und ziehen Sie sie hierher.`,
      fr: `Les données de cette notice sont dans un format que l'outil ne lit pas (par ex. NetCDF ou un service OPeNDAP) : {files}. Aucune donnée n'a été vérifiée, seulement la description de la notice. Pour vérifier les données, enregistrez le tableau en CSV ou Excel et déposez-le ici.`,
    },
    technical: `{file}: data only in formats not read (NetCDF, OPeNDAP ...): {files}; no data file checked.`,
  },
  {
    id: 'IN-RECORD-INACCESSIBLE',
    category: 'input',
    severity: 'error',
    exportPolicy: 'block',
    params: ['status', 'host'],
    plain: {
      pl: `Nie udało się otworzyć rekordu na {host} (błąd {status}); może być prywatny lub niepublikowany. Pobierz jego pliki lub metadane i przeciągnij je tutaj.`,
      en: `The record on {host} could not be opened (error {status}); it may be private or unpublished. Download its files or metadata and drop them here.`,
      de: `Der Eintrag auf {host} konnte nicht geöffnet werden (Fehler {status}); er ist möglicherweise privat oder unveröffentlicht. Laden Sie die Dateien oder Metadaten herunter und ziehen Sie sie hierher.`,
      fr: `La notice sur {host} n'a pas pu être ouverte (erreur {status}) ; elle est peut-être privée ou non publiée. Téléchargez ses fichiers ou ses métadonnées et déposez-les ici.`,
    },
    plainByStatus: {
      server: {
        pl: `Serwer {host} zwrócił błąd ({status}), więc rekordu nie udało się otworzyć. To zwykle chwilowa awaria po stronie serwera: spróbuj ponownie później albo pobierz pliki lub metadane i przeciągnij je tutaj.`,
        en: `The server {host} returned an error ({status}), so the record could not be opened. This is usually a temporary fault on the server's side: try again later, or download its files or metadata and drop them here.`,
        de: `Der Server {host} hat einen Fehler gemeldet ({status}), daher konnte der Eintrag nicht geöffnet werden. Meist ist das eine vorübergehende Störung auf Serverseite: Versuchen Sie es später erneut oder laden Sie die Dateien oder Metadaten herunter und ziehen Sie sie hierher.`,
        fr: `Le serveur {host} a renvoyé une erreur ({status}), la notice n'a donc pas pu être ouverte. Il s'agit en général d'une panne passagère côté serveur : réessayez plus tard, ou téléchargez ses fichiers ou ses métadonnées et déposez-les ici.`,
      },
      other: {
        pl: `Nie udało się otworzyć rekordu na {host} (błąd {status}). Spróbuj ponownie później albo pobierz jego pliki lub metadane i przeciągnij je tutaj.`,
        en: `The record on {host} could not be opened (error {status}). Try again later, or download its files or metadata and drop them here.`,
        de: `Der Eintrag auf {host} konnte nicht geöffnet werden (Fehler {status}). Versuchen Sie es später erneut oder laden Sie die Dateien oder Metadaten herunter und ziehen Sie sie hierher.`,
        fr: `La notice sur {host} n'a pas pu être ouverte (erreur {status}). Réessayez plus tard, ou téléchargez ses fichiers ou ses métadonnées et déposez-les ici.`,
      },
    },
    technical: `{file}: HTTP {status} from {host}; record metadata not readable, continuing with what the other sources provided.`,
  },
  {
    id: 'IN-HOST-NOT-ALLOWED',
    category: 'input',
    severity: 'warning',
    exportPolicy: 'show',
    params: ['host'],
    plain: {
      pl: `Link prowadzi do {host}, a to narzędzie nie może otwierać tej strony. Pobierz plik samodzielnie i przeciągnij go tutaj.`,
      en: `A link points to {host}, which this tool is not allowed to open. Download the file yourself and drop it here.`,
      de: `Ein Link führt zu {host}, den dieses Werkzeug nicht öffnen darf. Laden Sie die Datei selbst herunter und ziehen Sie sie hierher.`,
      fr: `Un lien mène vers {host}, que cet outil n'est pas autorisé à ouvrir. Téléchargez le fichier vous-même et déposez-le ici.`,
    },
    technical: `{file}: host {host} is not on the allowlist (DATA_HOSTS); not fetched.`,
  },
  {
    id: 'IN-FETCH-BLOCKED',
    category: 'input',
    severity: 'warning',
    exportPolicy: 'show',
    params: ['host'],
    plain: {
      pl: `Przeglądarka nie mogła pobrać pliku z {host}. Pobierz plik samodzielnie i przeciągnij go tutaj.`,
      en: `Your browser could not download from {host}. Download the file yourself and drop it here.`,
      de: `Ihr Browser konnte nicht von {host} herunterladen. Laden Sie die Datei selbst herunter und ziehen Sie sie hierher.`,
      fr: `Votre navigateur n'a pas pu télécharger depuis {host}. Téléchargez le fichier vous-même et déposez-le ici.`,
    },
    technical: `{file}: fetch from {host} blocked in browser mode (CORS, CSP or network error).`,
  },
  {
    id: 'IN-FETCH-TIMEOUT',
    category: 'input',
    severity: 'warning',
    exportPolicy: 'show',
    params: ['host'],
    plain: {
      pl: `{host} nie zaczął odpowiadać w ciągu 30 sekund, więc przeglądarka przestała czekać. Spróbuj ponownie później albo przełącz na tryb serwera.`,
      en: `{host} did not start to answer within 30 seconds, so the browser stopped waiting. Try again later or switch to server mode.`,
      de: `{host} hat innerhalb von 30 Sekunden nicht zu antworten begonnen, daher hat der Browser das Warten beendet. Versuchen Sie es später erneut oder wechseln Sie in den Servermodus.`,
      fr: `{host} n'a pas commencé à répondre en 30 secondes ; le navigateur a cessé d'attendre. Réessayez plus tard ou passez en mode serveur.`,
    },
    technical: `{file}: no response from {host} within 30 s in browser mode; the request was abandoned.`,
  },
  {
    id: 'IN-FETCH-INTERRUPTED',
    category: 'input',
    severity: 'error',
    exportPolicy: 'block',
    params: ['host'],
    plain: {
      pl: `Pobieranie z {host} przerwało się albo trwało zbyt długo, więc archiwum nie zostało sprawdzone. Takie serwery bywają wolne: spróbuj ponownie za kilka minut albo pobierz archiwum (.zip) samodzielnie i przeciągnij je tutaj.`,
      en: `The download from {host} was cut off or took too long, so the archive was not checked. Such servers can be slow: try again in a few minutes, or download the archive (.zip) yourself and drop it here.`,
      de: `Der Download von {host} wurde abgebrochen oder dauerte zu lange, daher wurde das Archiv nicht geprüft. Solche Server sind manchmal langsam: Versuchen Sie es in einigen Minuten erneut oder laden Sie das Archiv (.zip) selbst herunter und ziehen Sie es hierher.`,
      fr: `Le téléchargement depuis {host} a été interrompu ou a duré trop longtemps, l'archive n'a donc pas été vérifiée. Ces serveurs sont parfois lents : réessayez dans quelques minutes, ou téléchargez l'archive (.zip) vous-même et déposez-la ici.`,
    },
    technical: `{file}: download from {host} timed out (server mode: proxy limit) or the connection was cut before the body was complete; nothing was read.`,
  },
  {
    id: 'IN-ARCHIVE-TOO-LARGE',
    category: 'input',
    severity: 'error',
    exportPolicy: 'block',
    params: ['host', 'mb'],
    plain: {
      pl: `Archiwum z {host} jest większe niż {mb} MB, więc serwer nie przekazał go do sprawdzenia. Pobierz je samodzielnie, rozpakuj i przeciągnij tutaj sam plik główny (np. occurrence.txt); przeciągnięte archiwum ma ten sam limit.`,
      en: `The archive on {host} is larger than {mb} MB, so the server did not pass it on to be checked. Download it yourself, unpack it and drop the core file (for example occurrence.txt) here; a dropped archive has the same limit.`,
      de: `Das Archiv auf {host} ist größer als {mb} MB, daher hat der Server es nicht zur Prüfung weitergegeben. Laden Sie es selbst herunter, entpacken Sie es und ziehen Sie die Kerndatei (z. B. occurrence.txt) hierher; ein hierher gezogenes Archiv hat dieselbe Grenze.`,
      fr: `L'archive sur {host} dépasse {mb} Mo, le serveur ne l'a donc pas transmise pour vérification. Téléchargez-la vous-même, décompressez-la et déposez ici le fichier central (par ex. occurrence.txt) ; une archive déposée a la même limite.`,
    },
    technical: `{file}: archive from {host} above the proxy limit of {mb} MB (HTTP 413); not read.`,
  },
  {
    id: 'IN-ARCHIVE-DAILY-BUDGET',
    category: 'input',
    severity: 'error',
    exportPolicy: 'block',
    params: ['host'],
    plain: {
      pl: `Dzienny limit pobierania archiwów przez serwer (z {host}) dla tego adresu IP został wykorzystany, więc archiwum nie zostało sprawdzone. Limit odnawia się w ciągu 24 godzin; możesz też pobrać archiwum (.zip) samodzielnie i przeciągnąć je tutaj.`,
      en: `The daily budget for archive downloads through the server (from {host}) is used up for this IP address, so the archive was not checked. It starts again within 24 hours; you can also download the archive (.zip) yourself and drop it here.`,
      de: `Das Tageskontingent für Archiv-Downloads über den Server (von {host}) ist für diese IP-Adresse aufgebraucht, daher wurde das Archiv nicht geprüft. Es beginnt innerhalb von 24 Stunden neu; Sie können das Archiv (.zip) auch selbst herunterladen und hierher ziehen.`,
      fr: `Le quota quotidien de téléchargements d'archives via le serveur (depuis {host}) est épuisé pour cette adresse IP ; l'archive n'a donc pas été vérifiée. Il repart dans les 24 heures ; vous pouvez aussi télécharger l'archive (.zip) vous-même et la déposer ici.`,
    },
    technical: `{file}: the proxy answered 429 archive_daily_budget for {host}: this client used its daily archive requests or bytes; not read.`,
  },
  {
    id: 'IN-ARCHIVE-BUSY',
    category: 'input',
    severity: 'error',
    exportPolicy: 'block',
    params: ['host'],
    plain: {
      pl: `Z tego adresu IP trwają dwa pobierania archiwów przez serwer, więc archiwum z {host} nie zostało sprawdzone. Poczekaj, aż się skończą, i sprawdź ponownie (po jednym archiwum naraz).`,
      en: `Two archive downloads through the server are in progress from this IP address, so the archive from {host} was not checked. Wait for them to finish and check again (one archive at a time).`,
      de: `Von dieser IP-Adresse laufen zwei Archiv-Downloads über den Server, daher wurde das Archiv von {host} nicht geprüft. Warten Sie, bis sie fertig sind, und prüfen Sie erneut (ein Archiv nach dem anderen).`,
      fr: `Deux téléchargements d'archives via le serveur sont en cours depuis cette adresse IP ; l'archive de {host} n'a donc pas été vérifiée. Attendez leur fin puis vérifiez à nouveau (une archive à la fois).`,
    },
    technical: `{file}: the proxy answered 429 archive_busy for {host}: this client already has the maximum of 2 archive downloads in flight; not read.`,
  },
  {
    id: 'IN-IPT-HOST-NOT-LISTED',
    category: 'input',
    severity: 'warning',
    exportPolicy: 'show',
    params: ['host'],
    plain: {
      pl: `Archiwum tego zbioru leży na serwerze {host}, którego to narzędzie jeszcze nie odczytuje (zna tylko stałą listę serwerów IPT). Pobierz archiwum (.zip) samodzielnie i przeciągnij je tutaj.`,
      en: `The archive of this dataset is on {host}, a server this tool does not read from yet (it knows only a fixed list of IPT servers). Download the archive (.zip) yourself and drop it here.`,
      de: `Das Archiv dieses Datensatzes liegt auf {host}, einem Server, von dem dieses Werkzeug noch nicht liest (es kennt nur eine feste Liste von IPT-Servern). Laden Sie das Archiv (.zip) selbst herunter und ziehen Sie es hierher.`,
      fr: `L'archive de ce jeu de données se trouve sur {host}, un serveur que cet outil ne lit pas encore (il ne connaît qu'une liste fixe de serveurs IPT). Téléchargez l'archive (.zip) vous-même et déposez-la ici.`,
    },
    technical: `{file}: archive host {host} (or its scheme, port or credentials) is not on the static IPT list (config/ipt.ts); not fetched.`,
  },
  {
    id: 'IN-NO-DWC-ARCHIVE',
    category: 'input',
    severity: 'error',
    exportPolicy: 'block',
    params: ['registry'],
    plain: {
      pl: `{registry} zna ten zbiór danych, ale nie podaje dla niego archiwum Darwin Core (.zip) do pobrania, więc nie ma czego sprawdzić. Pobierz dane od wydawcy i przeciągnij je tutaj.`,
      en: `{registry} knows this dataset but lists no downloadable Darwin Core Archive (.zip) for it, so there is nothing to check. Get the data from the publisher and drop it here.`,
      de: `{registry} kennt diesen Datensatz, führt dafür aber kein herunterladbares Darwin-Core-Archiv (.zip) auf, es gibt also nichts zu prüfen. Besorgen Sie die Daten beim Herausgeber und ziehen Sie sie hierher.`,
      fr: `{registry} connaît ce jeu de données mais n'indique aucune archive Darwin Core (.zip) à télécharger, il n'y a donc rien à vérifier. Obtenez les données auprès de l'éditeur et déposez-les ici.`,
    },
    technical: `{file}: {registry} lists no DWC_ARCHIVE endpoint (GBIF) or no archive URL (OBIS) for this dataset.`,
  },
  {
    id: 'IN-FILE-HELD-BACK',
    category: 'input',
    severity: 'warning',
    exportPolicy: 'show',
    params: ['host'],
    plain: {
      pl: `Tego pliku nie sprawdzono: {host} wstrzymuje do niego dostęp (ograniczony dostęp lub embargo). To nie jest błąd w danych, ale brak uwag nic o nim nie mówi. Poproś właściciela danych o dostęp i przeciągnij plik tutaj.`,
      en: `This file was not checked: {host} holds it back (restricted access or an embargo). That is not an error in the data, but the absence of remarks says nothing about it. Ask the data owner for access, then drop the file here.`,
      de: `Diese Datei wurde nicht geprüft: {host} hält sie zurück (eingeschränkter Zugang oder Embargo). Das ist kein Fehler in den Daten, aber das Fehlen von Hinweisen sagt nichts über sie aus. Bitten Sie die Dateneigner um Zugang und ziehen Sie die Datei dann hierher.`,
      fr: `Ce fichier n'a pas été vérifié : {host} le retient (accès restreint ou embargo). Ce n'est pas une erreur dans les données, mais l'absence de remarque ne dit rien à son sujet. Demandez l'accès aux détenteurs des données, puis déposez le fichier ici.`,
    },
    technical: `{file}: held back by {host} (restricted access or embargo); not downloaded, not checked.`,
  },
  {
    id: 'IN-FILE-TOO-LARGE',
    category: 'input',
    severity: 'warning',
    exportPolicy: 'show',
    params: ['mb'],
    plain: {
      pl: `Tego pliku nie odczytano: jest większy niż {mb} MB, czyli najwięcej, ile pobiera się z linku. Nie został sprawdzony, więc brak uwag nic o nim nie mówi. Pobierz go i przeciągnij tutaj.`,
      en: `This file was not read: it is larger than {mb} MB, the most that is read from a link. It was not checked, so the absence of remarks says nothing about it. Download it and drop it here.`,
      de: `Diese Datei wurde nicht gelesen: Sie ist größer als {mb} MB, dem Maximum für Dateien aus einem Link. Sie wurde nicht geprüft, das Fehlen von Hinweisen sagt also nichts über sie aus. Laden Sie sie herunter und ziehen Sie sie hierher.`,
      fr: `Ce fichier n'a pas été lu : il dépasse {mb} Mo, le maximum lu depuis un lien. Il n'a pas été vérifié ; l'absence de remarque ne dit donc rien à son sujet. Téléchargez-le et déposez-le ici.`,
    },
    technical: `{file}: larger than {mb} MB; not downloaded, not checked.`,
  },
  {
    id: 'IN-FILES-NOT-READ',
    category: 'input',
    severity: 'warning',
    exportPolicy: 'show',
    params: ['files'],
    plain: {
      pl: `Tych plików zbioru nie sprawdzono, bo narzędzie nie czyta ich formatu (np. zip, NetCDF): {files}. Brak uwag nic o nich nie mówi. Jeśli są w nich dane, rozpakuj je lub zapisz jako CSV albo Excel i przeciągnij tutaj.`,
      en: `These files of the dataset were not checked because the tool does not read their format (such as zip or NetCDF): {files}. The absence of remarks says nothing about them. If they hold data, unpack them or save them as CSV or Excel and drop them here.`,
      de: `Diese Dateien des Datensatzes wurden nicht geprüft, weil das Werkzeug ihr Format nicht liest (z. B. zip, NetCDF): {files}. Das Fehlen von Hinweisen sagt nichts über sie aus. Wenn sie Daten enthalten, entpacken Sie sie oder speichern Sie sie als CSV oder Excel und ziehen Sie sie hierher.`,
      fr: `Ces fichiers du jeu de données n'ont pas été vérifiés, car l'outil ne lit pas leur format (par ex. zip, NetCDF) : {files}. L'absence de remarque ne dit rien à leur sujet. S'ils contiennent des données, décompressez-les ou enregistrez-les en CSV ou Excel et déposez-les ici.`,
    },
    technical: `{file}: not read (format not supported): {files}.`,
  },
  {
    id: 'IN-DATAVERSE-FILES',
    category: 'input',
    severity: 'info',
    exportPolicy: 'show',
    params: ['host', 'version'],
    plain: {
      pl: `Odczytano wersję {version} tego zbioru, najnowszą opublikowaną, z {host}.`,
      en: `Read version {version} of this dataset, the latest published one, from {host}.`,
      de: `Version {version} dieses Datensatzes, die neueste veröffentlichte, von {host} gelesen.`,
      fr: `Version {version} de ce jeu de données, la dernière publiée, lue depuis {host}.`,
    },
    plainIf: [
      {
        param: 'original',
        plain: {
          pl: `Tabele odczytane w oryginale, tak jak wgrał je autor: {original}.`,
          en: `Tables read as the author uploaded them (the original): {original}.`,
          de: `Tabellen im Original gelesen, wie vom Autor hochgeladen: {original}.`,
          fr: `Tableaux lus dans leur original, tel que déposé par l'auteur : {original}.`,
        },
      },
      {
        param: 'converted',
        plain: {
          pl: `Tabele odczytane z kopii .tab zrobionej przez Dataverse, bo oryginału nie da się odczytać: {converted}.`,
          en: `Tables read as the .tab copy Dataverse made, because the original cannot be read: {converted}.`,
          de: `Tabellen als .tab-Kopie von Dataverse gelesen, weil das Original nicht lesbar ist: {converted}.`,
          fr: `Tableaux lus dans la copie .tab faite par Dataverse, car l'original est illisible : {converted}.`,
        },
      },
      {
        param: 'none',
        plain: {
          pl: `Nie odczytano żadnego pliku z danymi, więc danych nie sprawdzono.`,
          en: `No data file was read, so the data were not checked.`,
          de: `Keine Datendatei wurde gelesen, die Daten wurden also nicht geprüft.`,
          fr: `Aucun fichier de données n'a été lu : les données n'ont donc pas été vérifiées.`,
        },
      },
    ],
    technical: `{file}: read version {version} (latest published) from {host}. {value}`,
  },
  {
    id: 'IN-FILE-UNREADABLE',
    category: 'input',
    severity: 'error',
    exportPolicy: 'block',
    params: ['files'],
    plain: {
      pl: `Nie udało się odczytać żadnego z podanych plików ({files}); może być uszkodzony lub w nieobsługiwanym formacie. Niczego nie sprawdzono, więc brak uwag nie oznacza, że dane są w porządku. Zapisz plik ponownie (np. jako CSV lub Excel) i dodaj go jeszcze raz.`,
      en: `None of the files could be read ({files}); a file may be damaged or in an unsupported format. Nothing was checked, so the absence of other remarks does not mean the data are fine. Save the file again (for example as CSV or Excel) and add it once more.`,
      de: `Keine der Dateien konnte gelesen werden ({files}); eine Datei ist möglicherweise beschädigt oder nicht unterstützt. Es wurde nichts geprüft, das Fehlen weiterer Hinweise heißt also nicht, dass die Daten in Ordnung sind. Speichern Sie die Datei erneut (z. B. als CSV oder Excel) und fügen Sie sie noch einmal hinzu.`,
      fr: `Aucun des fichiers n'a pu être lu ({files}) ; un fichier est peut-être endommagé ou dans un format non pris en charge. Rien n'a été vérifié : l'absence d'autres remarques ne signifie donc pas que les données sont correctes. Enregistrez à nouveau le fichier (par ex. en CSV ou Excel) et ajoutez-le une fois de plus.`,
    },
    technical: `{file}: no input file could be parsed ({files}); nothing was checked.`,
  },
  {
    id: 'IN-LAYOUT-UNSUPPORTED',
    category: 'input',
    severity: 'error',
    exportPolicy: 'block',
    params: ['reason'],
    plain: {
      pl: `Narzędzie nie potrafi odczytać układu tej tabeli ({reason}). Zmień ją tak, by miała jeden wiersz nagłówka i jeden wiersz na próbkę, i spróbuj ponownie.`,
      en: `The tool cannot read the layout of this table ({reason}). Reshape it into one header row with one row per sample and try again.`,
      de: `Das Werkzeug kann den Aufbau dieser Tabelle nicht lesen ({reason}). Formen Sie sie in eine Kopfzeile mit einer Zeile pro Probe um und versuchen Sie es erneut.`,
      fr: `L'outil ne peut pas lire la structure de ce tableau ({reason}). Remettez-le en forme avec une ligne d'en-tête et une ligne par échantillon, puis réessayez.`,
    },
    technical: `{file} sheet {sheet}: layout not supported: {reason}.`,
  },
  {
    id: 'IN-ENCODING-FALLBACK',
    category: 'input',
    severity: 'info',
    exportPolicy: 'accept',
    params: ['encoding'],
    plain: {
      pl: `Plik nie jest zapisany w UTF-8, więc odczytano go jako {encoding}. Sprawdź, czy polskie i inne znaki specjalne wyglądają poprawnie.`,
      en: `The file is not saved as UTF-8, so it was read as {encoding}. Check that accented letters look right.`,
      de: `Die Datei ist nicht als UTF-8 gespeichert und wurde daher als {encoding} gelesen. Prüfen Sie, ob Umlaute und Sonderzeichen richtig aussehen.`,
      fr: `Le fichier n'est pas enregistré en UTF-8 ; il a été lu en {encoding}. Vérifiez que les lettres accentuées s'affichent correctement.`,
    },
    technical: `{file}: bytes are not valid UTF-8; decoded as {encoding}. The 8-bit pick is the reader's decision when the bytes are not UTF-8, so the outcome is accepted once before the export.`,
  },
  {
    id: 'IN-ENCODING-AMBIGUOUS',
    category: 'input',
    severity: 'warning',
    exportPolicy: 'block',
    params: ['encoding', 'readings', 'count'],
    plain: {
      pl: `Plik nie jest zapisany w UTF-8, a jego litery czytają się na {count} różne sposoby: {readings}. Odczytano go jako {encoding}. Sprawdź, który odczyt jest poprawny, i zapisz plik ponownie jako UTF-8.`,
      en: `This file is not UTF-8, and its letters read {count} different ways: {readings}. It was read as {encoding}. Check which reading is right and save the file again as UTF-8.`,
      de: `Diese Datei ist nicht UTF-8, und ihre Buchstaben lassen sich auf {count} verschiedene Arten lesen: {readings}. Sie wurde als {encoding} gelesen. Prüfen Sie, welche Lesart stimmt, und speichern Sie die Datei erneut als UTF-8.`,
      fr: `Ce fichier n'est pas en UTF-8, et ses lettres se lisent de {count} façons différentes : {readings}. Il a été lu en {encoding}. Vérifiez quelle lecture est la bonne et enregistrez de nouveau le fichier en UTF-8.`,
    },
    technical: `{file}: bytes are not valid UTF-8 and read {count} different ways across windows-1250, ISO-8859-2 and windows-1252 ({readings}); decoded as {encoding}. Code pages that decode the bytes alike count as one reading, so a file all three read alike raises IN-ENCODING-FALLBACK instead. The checker reports and keeps its pick; the converter blocks until the person names the encoding.`,
  },
  {
    id: 'IN-DECIMAL-COMMA',
    category: 'input',
    severity: 'info',
    exportPolicy: 'accept',
    params: [],
    plain: {
      pl: `W tym pliku liczby mają przecinek dziesiętny (3,14). Odczytano je w ten sposób; przy publikacji użyj kropki dziesiętnej.`,
      en: `This file writes numbers with a decimal comma (3,14). They were read that way; use a decimal point when you publish.`,
      de: `Diese Datei schreibt Zahlen mit Dezimalkomma (3,14). Sie wurden so gelesen; verwenden Sie bei der Veröffentlichung einen Dezimalpunkt.`,
      fr: `Ce fichier écrit les nombres avec une virgule décimale (3,14). Ils ont été lus ainsi ; utilisez un point décimal lors de la publication.`,
    },
    technical: `{file}: decimal comma detected (semicolon or tab delimiter, most numeric cells look like 3,14); values parsed with ',' as the decimal separator. The decimal comma is the reader's decision (50 rows, 80 %), so the outcome is accepted once before the export.`,
  },
  {
    id: 'IN-DECIMAL-AMBIGUOUS',
    category: 'input',
    severity: 'warning',
    // export (/convert): the reader chose the decimal reading of a comma that may be a thousands separator; only the person knows which the file means
    exportPolicy: 'block',
    params: ['column', 'index', 'count', 'asDecimal', 'asThousands'],
    plain: {
      pl: `W kolumnie „{column}” każda liczba z przecinkiem ma po nim trzy cyfry ({count} {+count:komórka|komórki|komórek}), więc „{value}” może znaczyć {asDecimal} albo {asThousands}. Odczytano je z przecinkiem dziesiętnym ({asDecimal}). Sprawdź, które znaczenie ma plik.`,
      en: `In column "{column}" every number with a comma has three digits after it ({count} {+count:cell|cells}), so "{value}" can be {asDecimal} or {asThousands}. They were read with a decimal comma ({asDecimal}). Check which one the file means.`,
      de: `In der Spalte „{column}“ hat jede Zahl mit Komma drei Ziffern danach ({count} {+count:Zelle|Zellen}), daher kann „{value}“ {asDecimal} oder {asThousands} bedeuten. Sie wurden mit Dezimalkomma gelesen ({asDecimal}). Prüfen Sie, was die Datei meint.`,
      fr: `Dans la colonne « {column} », chaque nombre avec une virgule a trois chiffres après elle ({count} {+count:cellule|cellules}), donc « {value} » peut valoir {asDecimal} ou {asThousands}. Ils ont été lus avec une virgule décimale ({asDecimal}). Vérifiez ce que veut dire le fichier.`,
    },
    plainIf: [
      {
        param: 'thousandsSeen',
        plain: {
          pl: `Kolumna ma też wartość „{thousandsSeen}” z przecinkami jako separatorami tysięcy, więc przecinek może tu oznaczać tysiące; pozostałe liczby odczytano jako dziesiętne.`,
          en: `The column also holds "{thousandsSeen}", written with commas as thousands separators, so these numbers may be thousands; the tool still read the others as decimals.`,
          de: `Die Spalte enthält auch „{thousandsSeen}“, mit Kommas als Tausendertrennzeichen geschrieben, daher könnten diese Zahlen Tausender sein; das Werkzeug hat die übrigen dennoch als Dezimalzahlen gelesen.`,
          fr: `La colonne contient aussi « {thousandsSeen} », écrit avec des virgules comme séparateurs de milliers, donc ces nombres peuvent être des milliers ; l'outil a pourtant lu les autres comme des décimales.`,
        },
      },
    ],
    technical: `{file} sheet {sheet}: column {index} "{column}": every cell with a comma ({count}) has exactly three digits after it, so the comma may be a decimal comma ({asDecimal}) or a thousands separator ({asThousands}) for "{value}". Read as decimal; the file does not say which. Judged per column over all rows: one value with 1, 2 or 4 or more decimals settles it.`,
  },
  {
    id: 'IN-HEADER-SHORT',
    category: 'input',
    severity: 'warning',
    // export (/convert): the header had fewer names than the rows have values: the tool cannot know where names are missing, so values may sit under another column's name (/check: a warning)
    exportPolicy: 'accept',
    params: ['header', 'count', 'rows', 'width', 'extra', 'range'],
    plain: {
      pl: `Nagłówek ma {header} {+header:nazwę|nazwy|nazw}, ale {count} z {rows} wierszy ma {width} {+width:wartość|wartości|wartości}, więc brakuje {extra} {+extra:nazwy|nazw|nazw}. Narzędzie nie wie, gdzie: dodatkowe wartości na końcu pokazuje jako {+extra:Kolumna|Kolumny|Kolumny} {range}. Jeśli nazw brakuje wcześniej w nagłówku, kolumny od tego miejsca niosą wartości sąsiedniej kolumny: sprawdź też pierwsze wartości ostatnich nazwanych kolumn i nadaj każdej kolumnie znaczenie jej wartości.`,
      en: `The header has {header} {+header:name|names}, but {count} of {rows} rows have {width} values, so {extra} {+extra:name is|names are} missing. The tool cannot tell where: it shows the extra values at the end as {+extra:Column|Columns} {range}. If names are missing earlier in the header, the columns from that point on carry the values of their neighbour: check the first values of the last named columns too, and give each column the meaning of its values.`,
      de: `Die Kopfzeile hat {header} {+header:Name|Namen}, aber {count} von {rows} Zeilen haben {width} Werte, daher {+extra:fehlt|fehlen} {extra} {+extra:Name|Namen}. Das Werkzeug kann nicht erkennen, wo: Es zeigt die zusätzlichen Werte am Ende als {+extra:Spalte|Spalten} {range}. Fehlen Namen weiter vorn in der Kopfzeile, tragen die Spalten ab dieser Stelle die Werte ihrer Nachbarn: Prüfen Sie auch die ersten Werte der letzten benannten Spalten und geben Sie jeder Spalte die Bedeutung ihrer Werte.`,
      fr: `L'en-tête compte {header} {+header:nom|noms}, mais {count} lignes sur {rows} ont {width} valeurs, donc {extra} {+extra:nom manque|noms manquent}. L'outil ne peut pas savoir où : il montre les valeurs en trop à la fin comme {+extra:Colonne|Colonnes} {range}. Si des noms manquent plus tôt dans l'en-tête, les colonnes à partir de ce point portent les valeurs de leur voisine : vérifiez aussi les premières valeurs des dernières colonnes nommées et donnez à chaque colonne le sens de ses valeurs.`,
    },
    technical: `{file}: the header has {header} names; {count} of {rows} data rows have {width} fields; {extra} names missing, position unknown; the extra values are shown as Column {range} (internal names "Column N").`,
  },
  {
    id: 'IN-HEADER-UNITS-READ',
    category: 'input',
    severity: 'info',
    exportPolicy: 'show',
    params: ['count', 'example'],
    plain: {
      pl: `Wiersz {lines} zawiera jednostki, a nie dane: {count} {+count:kolumna dostała|kolumny dostały|kolumn dostało} jednostkę w nazwie (na przykład „{example}”). Ten wiersz nie jest liczony jako wiersz danych, a numery wierszy w raporcie pozostają numerami wierszy pliku.`,
      en: `Line {lines} holds units, not data: {count} {+count:column|columns} got the unit in the name (for example "{example}"). That line is not counted as a data row, and the line numbers in this report stay the file's own.`,
      de: `Zeile {lines} enthält Einheiten, keine Daten: {count} {+count:Spalte hat|Spalten haben} die Einheit im Namen erhalten (zum Beispiel „{example}“). Diese Zeile zählt nicht als Datenzeile, und die Zeilennummern in diesem Bericht bleiben die der Datei.`,
      fr: `La ligne {lines} contient des unités, pas des données : {count} {+count:colonne a reçu|colonnes ont reçu} l'unité dans leur nom (par exemple « {example} »). Cette ligne n'est pas comptée comme une ligne de données, et les numéros de ligne de ce rapport restent ceux du fichier.`,
    },
    technical: `{file} sheet {sheet}: line {lines} is a second header row in which every filled cell is a unit; {count} column names now carry their unit as "name [unit]", the first being "{example}". Cells are not changed; the row is not a data row.`,
  },
  {
    id: 'IN-HEADER-UNITS-NAMED',
    category: 'input',
    severity: 'info',
    exportPolicy: 'show',
    params: [],
    plain: {
      pl: `Wiersz {lines} zawiera jednostki, a nie dane: nazwy kolumn też je zawierają. Ten wiersz nie jest liczony jako wiersz danych, a numery wierszy w raporcie pozostają numerami wierszy pliku.`,
      en: `Line {lines} holds units, not data: the column names carry them as well. That line is not counted as a data row, and the line numbers in this report stay the file's own.`,
      de: `Zeile {lines} enthält Einheiten, keine Daten: die Spaltennamen tragen sie ebenfalls. Diese Zeile zählt nicht als Datenzeile, und die Zeilennummern in diesem Bericht bleiben die der Datei.`,
      fr: `La ligne {lines} contient des unités, pas des données : les noms des colonnes les portent aussi. Cette ligne n'est pas comptée comme une ligne de données, et les numéros de ligne de ce rapport restent ceux du fichier.`,
    },
    technical: `{file} sheet {sheet}: line {lines} is a second header row in which every filled cell is a unit, and every column it names carries the same unit in its header too. No name is changed; the row is not a data row.`,
  },
  {
    id: 'IN-PERCENT-READ',
    category: 'input',
    severity: 'info',
    exportPolicy: 'show',
    params: ['column', 'count', 'stored', 'shown'],
    plain: {
      pl: `{count} {+count:komórka|komórki|komórek} kolumny „{column}” {+count:ma|mają|mają} format procentowy i {+count:odczytano|odczytano|odczytano} tak, jak są widoczne ({stored} odczytano jako {shown}).`,
      en: `{count} {+count:cell|cells} of column "{column}" {+count:is|are} formatted as a percentage and {+count:was|were} read as shown ({stored} is read as {shown}).`,
      de: `{count} {+count:Zelle|Zellen} der Spalte „{column}“ {+count:ist|sind} als Prozent formatiert und {+count:wurde|wurden} so gelesen, wie sie angezeigt {+count:wird|werden} ({stored} wird als {shown} gelesen).`,
      fr: `{count} {+count:cellule|cellules} de la colonne « {column} » {+count:est mise|sont mises} en forme de pourcentage et {+count:a été lue|ont été lues} {+count:telle qu'affichée|telles qu'affichées} ({stored} est lu comme {shown}).`,
    },
    technical: `{file} sheet {sheet}: {count} numeric cells of column "{column}" have a number format with a percent sign; the stored number's decimal point was moved two places right (first: {stored} read as {shown}). The cell's formatted text (rounded) is not used.`,
  },
  {
    id: 'IN-COLUMN-NO-HEADER',
    category: 'input',
    severity: 'warning',
    exportPolicy: 'show',
    params: ['column', 'count'],
    plain: {
      pl: `Kolumna {column} ma wartości w {count} {+count:wierszu|wierszach|wierszach}, ale nie ma nazwy w nagłówku ({+lines:wiersz|wiersze|wiersze} {lines}). Jest odczytana jako kolumna bez nazwy; nadaj jej nazwę w pliku albo powiedz w /convert, co zawiera.`,
      en: `Column {column} has values in {count} {+count:row|rows} but no name in the header ({+lines:line|lines} {lines}). It is read as a column without a name; give it a name in the file, or say on /convert what it holds.`,
      de: `Die Spalte {column} hat Werte in {count} {+count:Zeile|Zeilen}, aber keinen Namen in der Kopfzeile ({+lines:Zeile|Zeilen} {lines}). Sie wird als Spalte ohne Namen gelesen; geben Sie ihr in der Datei einen Namen oder sagen Sie in /convert, was sie enthält.`,
      fr: `La colonne {column} a des valeurs dans {count} {+count:ligne|lignes} mais pas de nom dans l'en-tête ({+lines:ligne|lignes} {lines}). Elle est lue comme une colonne sans nom ; donnez-lui un nom dans le fichier, ou dites sur /convert ce qu'elle contient.`,
    },
    technical: `{file} sheet {sheet}: column {column} holds a value in {count} data rows (lines {lines}) but the header row has no name there or to its right; read as an unnamed column ("Column N"), every cell kept where it is.`,
  },
  {
    id: 'IN-DATE1904',
    category: 'input',
    severity: 'info',
    exportPolicy: 'show',
    params: [],
    citations: [CITE.excelDateSystems],
    plain: {
      pl: `Ten plik Excela używa starszego systemu dat 1904 (daty różnią się o 1462 dni od zwykłego systemu). Daty przeliczono odpowiednio; sprawdź kilka z nich.`,
      en: `This Excel file uses the older 1904 date system (dates differ by 1462 days from the usual one). Dates were converted accordingly; check a few of them.`,
      de: `Diese Excel-Datei verwendet das ältere 1904-Datumssystem (Daten weichen um 1462 Tage vom üblichen System ab). Die Daten wurden entsprechend umgerechnet; prüfen Sie einige davon.`,
      fr: `Ce fichier Excel utilise l'ancien système de dates 1904 (les dates diffèrent de 1462 jours par rapport au système habituel). Les dates ont été converties en conséquence ; vérifiez-en quelques-unes.`,
    },
    technical: `{file}: workbook date1904 flag is set; serial dates converted with epoch 1904-01-01 (1462 days offset from the 1900 system).`,
  },
  {
    id: 'IN-PANGAEA-EVENT-USED',
    category: 'input',
    severity: 'info',
    exportPolicy: 'show',
    params: ['columns', 'events', 'count'],
    plain: {
      pl: `Tabela nie ma własnej pozycji ani daty dla tych wierszy, więc użyto bloku Event(s) z nagłówka pliku: dodano kolumny {columns} ({count} {+count:wiersz|wiersze|wierszy}). Jedno zdarzenie dotyczy każdego wiersza; przy kilku wiersz bierze zdarzenie z kolumny Event. Sprawdź wartości.`,
      en: `The table has no position or date of its own for these rows, so the Event(s) block of the file header was used: columns {columns} were added ({count} {+count:row|rows}). One event applies to every row; with several, each row takes the event named in its Event column. Check the values.`,
      de: `Die Tabelle hat für diese Zeilen keine eigene Position oder kein eigenes Datum, daher wurde der Event(s)-Block des Dateikopfs verwendet: Spalten {columns} wurden ergänzt ({count} {+count:Zeile|Zeilen}). Ein Ereignis gilt für jede Zeile; bei mehreren nimmt jede Zeile das in ihrer Spalte Event genannte. Prüfen Sie die Werte.`,
      fr: `Le tableau n'a pas de position ou de date propre pour ces lignes ; le bloc Event(s) de l'en-tête du fichier a donc servi : colonnes {columns} ajoutées ({count} {+count:ligne|lignes}). Un seul événement vaut pour chaque ligne ; avec plusieurs, chaque ligne prend celui que nomme sa colonne Event. Vérifiez les valeurs.`,
    },
    technical: `{file} sheet {sheet}: columns {columns} added from the Event(s) header block ({events} event(s)) for {count} row(s) that had no position or date of their own.`,
  },
  {
    id: 'IN-PANGAEA-EVENT-NOT-USED',
    category: 'input',
    severity: 'warning',
    exportPolicy: 'show',
    params: ['events'],
    plain: {
      pl: `Blok Event(s) w nagłówku pliku podaje pozycję lub datę, ale nie skopiowano ich do tabeli, a tabela nie ma własnych.`,
      en: `The Event(s) block in the file header gives a position or date, but none was copied into the table, and the table has none of its own.`,
      de: `Der Event(s)-Block im Dateikopf nennt eine Position oder ein Datum, aber nichts davon wurde in die Tabelle übernommen, und die Tabelle hat keine eigenen.`,
      fr: `Le bloc Event(s) de l'en-tête du fichier donne une position ou une date, mais rien n'en a été copié dans le tableau, et le tableau n'en a pas en propre.`,
    },
    plainIf: [
      {
        param: 'several',
        plain: {
          pl: `Blok wymienia {several} {+several:zdarzenie|zdarzenia|zdarzeń}, a tabela nie ma kolumny Event, więc nie wiadomo, który wiersz do którego należy. Dodaj kolumnę Event albo pozycję i datę.`,
          en: `The block lists {several} {+several:event|events} and the table has no Event column, so it is unknown which row belongs to which. Add an Event column, or position and date columns.`,
          de: `Der Block nennt {several} {+several:Ereignis|Ereignisse}, und die Tabelle hat keine Spalte Event, daher ist unklar, welche Zeile wozu gehört. Ergänzen Sie eine Spalte Event oder Position und Datum.`,
          fr: `Le bloc énumère {several} {+several:événement|événements} et le tableau n'a pas de colonne Event : on ne sait pas quelle ligne va avec lequel. Ajoutez une colonne Event, ou la position et la date.`,
        },
      },
      {
        param: 'track',
        plain: {
          pl: `Pozycja zdarzenia to trasa (początek i koniec się różnią), a nie punkt, więc nie jest pozycją próbki. Dodaj do tabeli kolumny pozycji.`,
          en: `The position of the event is a track (the start and the end differ), not a point, so it is not the position of a sample. Add position columns to the table.`,
          de: `Die Position des Ereignisses ist eine Strecke (Anfang und Ende unterscheiden sich), kein Punkt, also nicht die Position einer Probe. Ergänzen Sie Positionsspalten in der Tabelle.`,
          fr: `La position de l'événement est un trajet (le début et la fin diffèrent), pas un point : ce n'est pas la position d'un échantillon. Ajoutez des colonnes de position au tableau.`,
        },
      },
    ],
    technical: `{file} sheet {sheet}: Event(s) header block with {events} event(s) not copied into the table (no Event column for several events, or the position is a track).`,
  },
  {
    id: 'IN-PANGAEA-EVENT-UNMATCHED',
    category: 'input',
    severity: 'warning',
    exportPolicy: 'show',
    params: ['count'],
    plain: {
      pl: `{count} {+count:wiersz nie ma|wiersze nie mają|wierszy nie ma} zdarzenia w bloku Event(s) z nagłówka pliku: komórka Event jest pusta, wskazuje zdarzenie, którego tam nie ma, albo zdarzenie nie ma pozycji ani daty. Nic stamtąd nie wzięto dla tych wierszy. Uzupełnij je w tabeli.`,
      en: `{count} {+count:row has|rows have} no event in the Event(s) block of the file header: the Event cell is empty, names an event that is not listed there, or the event has no position or date. Nothing was taken from the block for these rows. Fill them in the table.`,
      de: `{count} {+count:Zeile hat|Zeilen haben} kein Ereignis im Event(s)-Block des Dateikopfs: Die Zelle Event ist leer, nennt ein dort nicht aufgeführtes Ereignis, oder das Ereignis hat keine Position oder kein Datum. Für diese Zeilen wurde nichts aus dem Block übernommen. Ergänzen Sie sie in der Tabelle.`,
      fr: `{count} {+count:ligne n'a|lignes n'ont} aucun événement dans le bloc Event(s) de l'en-tête du fichier : la cellule Event est vide, nomme un événement qui n'y figure pas, ou l'événement n'a ni position ni date. Rien n'a été pris dans le bloc pour ces lignes. Complétez-les dans le tableau.`,
    },
    technical: `{file} sheet {sheet}:{lines} {count} row(s) whose Event cell matches no event of the Event(s) header block that has a position or date; nothing was borrowed for them.`,
  },
  {
    id: 'IN-DWCA-NOT-ARCHIVE',
    category: 'input',
    severity: 'error',
    exportPolicy: 'block',
    params: [],
    plain: {
      pl: `Ten plik .zip nie jest archiwum Darwin Core (brak pliku meta.xml; może to w ogóle nie być ZIP, np. zapisana strona z błędem), więc niczego nie sprawdzono. Dodaj archiwum DwC-A pobrane z IPT, OBIS lub GBIF albo samą tabelę jako CSV lub Excel.`,
      en: `This .zip file is not a Darwin Core Archive (it has no meta.xml; it may not even be a ZIP, for example a saved error page), so nothing was checked. Add a DwC-A downloaded from an IPT, OBIS or GBIF, or the table itself as CSV or Excel.`,
      de: `Diese .zip-Datei ist kein Darwin-Core-Archiv (es fehlt die meta.xml; es ist womöglich gar kein ZIP, z. B. eine gespeicherte Fehlerseite), daher wurde nichts geprüft. Fügen Sie ein DwC-A von einem IPT, OBIS oder GBIF hinzu oder die Tabelle selbst als CSV oder Excel.`,
      fr: `Ce fichier .zip n'est pas une archive Darwin Core (il n'a pas de meta.xml ; ce n'est peut-être même pas un ZIP, par ex. une page d'erreur enregistrée) ; rien n'a donc été vérifié. Ajoutez un DwC-A issu d'un IPT, d'OBIS ou du GBIF, ou le tableau lui-même en CSV ou Excel.`,
    },
    technical: `{file}: file named .zip without a meta.xml at its root or in its single top-level folder (or not a zip at all); not a Darwin Core Archive, nothing read.`,
  },
  {
    id: 'IN-DWCA-UNSUPPORTED-CORE',
    category: 'input',
    severity: 'error',
    exportPolicy: 'block',
    params: ['core'],
    plain: {
      pl: `To archiwum Darwin Core, którego tabela główna to {core}. Narzędzie sprawdza tylko archiwa typu Occurrence lub Event, więc tego archiwum nie sprawdzono. To nie znaczy, że jest w porządku.`,
      en: `This is a Darwin Core Archive whose core table is {core}. The tool only checks Occurrence or Event archives, so this archive was not checked. That does not mean it is fine.`,
      de: `Dies ist ein Darwin-Core-Archiv, dessen Kerntabelle {core} ist. Das Werkzeug prüft nur Archive vom Typ Occurrence oder Event, daher wurde dieses Archiv nicht geprüft. Das heißt nicht, dass es in Ordnung ist.`,
      fr: `Cette archive Darwin Core a pour table centrale {core}. L'outil ne vérifie que les archives Occurrence ou Event ; celle-ci n'a donc pas été vérifiée. Cela ne veut pas dire qu'elle est correcte.`,
    },
    technical: `{file}: Darwin Core Archive with core rowType {core}; only Occurrence and Event cores are checked. Not checked.`,
  },
  {
    id: 'IN-DWCA-UNREADABLE',
    category: 'input',
    severity: 'error',
    exportPolicy: 'block',
    params: ['reason'],
    plain: {
      pl: `Nie udało się bezpiecznie odczytać tego archiwum ({reason}), więc niczego nie sprawdzono. Plik może być uszkodzony, zaszyfrowany lub zbyt duży. Pobierz go ponownie albo dodaj samą tabelę (np. occurrence.txt).`,
      en: `This archive could not be read safely ({reason}), so nothing was checked. The file may be damaged, encrypted or too large. Download it again, or add the table itself (for example occurrence.txt).`,
      de: `Dieses Archiv konnte nicht sicher gelesen werden ({reason}), daher wurde nichts geprüft. Die Datei ist möglicherweise beschädigt, verschlüsselt oder zu groß. Laden Sie sie erneut herunter oder fügen Sie die Tabelle selbst hinzu (z. B. occurrence.txt).`,
      fr: `Cette archive n'a pas pu être lue en toute sécurité ({reason}) ; rien n'a donc été vérifié. Le fichier est peut-être endommagé, chiffré ou trop volumineux. Téléchargez-le à nouveau ou ajoutez le tableau lui-même (par ex. occurrence.txt).`,
    },
    technical: `{file}: archive rejected or unreadable: {reason}. Nothing was checked.`,
  },
  {
    id: 'IN-DWCA-PARTIAL',
    category: 'input',
    severity: 'warning',
    exportPolicy: 'show',
    params: ['read', 'total'],
    plain: {
      pl: `CZĘŚCIOWE SPRAWDZENIE: tabela w archiwum jest duża, więc odczytano tylko pierwsze {read} z {total} wierszy. Pozostałych wierszy nie sprawdzono; brak uwag nie dotyczy całego pliku.`,
      en: `PARTIAL CHECK: the table in this archive is large, so only the first {read} of {total} rows were read. The remaining rows were not checked; a clean result does not cover the whole file.`,
      de: `TEILWEISE PRÜFUNG: Die Tabelle in diesem Archiv ist groß, daher wurden nur die ersten {read} von {total} Zeilen gelesen. Die übrigen Zeilen wurden nicht geprüft; ein unauffälliges Ergebnis gilt nicht für die ganze Datei.`,
      fr: `VÉRIFICATION PARTIELLE : le tableau de cette archive est volumineux ; seules les {read} premières lignes sur {total} ont été lues. Les autres n'ont pas été vérifiées ; l'absence de remarque ne couvre pas tout le fichier.`,
    },
    technical: `{file}: only the first {read} of {total} rows of the core file were read (row cap); the rest is unchecked. PARTIAL run.`,
  },
  {
    id: 'IN-DWCA-VERSION',
    category: 'input',
    severity: 'info',
    exportPolicy: 'show',
    params: ['title', 'version', 'core'],
    plain: {
      pl: `Odczytano archiwum Darwin Core „{title}”, wersja: {version}. Sprawdzono jego tabelę główną ({core}). Jeśli archiwum zostało od tego czasu zaktualizowane, wynik dotyczy starej wersji.`,
      en: `Read the Darwin Core Archive "{title}", version: {version}. Its core table ({core}) was checked. If the archive has been updated since, this result covers the older version.`,
      de: `Das Darwin-Core-Archiv „{title}“ wurde gelesen, Version: {version}. Seine Kerntabelle ({core}) wurde geprüft. Wurde das Archiv inzwischen aktualisiert, gilt dieses Ergebnis für die ältere Version.`,
      fr: `Archive Darwin Core « {title} » lue, version : {version}. Sa table centrale ({core}) a été vérifiée. Si l'archive a été mise à jour depuis, ce résultat concerne l'ancienne version.`,
    },
    technical: `{file}: Darwin Core Archive "{title}", version {version} (eml.xml packageId / pubDate); core rowType {core}.`,
  },
  {
    id: 'IN-DWCA-EVENT-CORE',
    category: 'input',
    severity: 'info',
    exportPolicy: 'show',
    params: ['occurrences'],
    plain: {
      pl: `Rdzeniem archiwum są zdarzenia (Event); rozszerzenie Occurrence ma {occurrences} {+occurrences:wiersz|wiersze|wierszy}. Pozycje i daty pochodzą ze zdarzeń, więc sprawdzono tabelę zdarzeń, a nie osobne wiersze występowań.`,
      en: `The archive's core is Event; its Occurrence extension has {occurrences} {+occurrences:row|rows}. Positions and dates belong to the events, so the event table was checked, not the occurrence rows one by one.`,
      de: `Der Kern des Archivs ist Event; die Occurrence-Erweiterung hat {occurrences} {+occurrences:Zeile|Zeilen}. Positionen und Daten gehören zu den Events, daher wurde die Event-Tabelle geprüft, nicht die einzelnen Occurrence-Zeilen.`,
      fr: `Le cœur de l'archive est Event ; son extension Occurrence compte {occurrences} {+occurrences:ligne|lignes}. Positions et dates appartiennent aux événements : c'est la table des événements qui a été vérifiée, pas les occurrences une à une.`,
    },
    technical: `{file}: Event core with an Occurrence extension of {occurrences} rows; positions and dates are the events', the event table was checked.`,
  },
];
