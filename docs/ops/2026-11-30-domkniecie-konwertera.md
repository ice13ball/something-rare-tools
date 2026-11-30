# Domknięcie prac nad /convert i /check — 30.11.2026

Zlecenie: Michał przez sesję AI-Wall, 30.11.2026 („co zostało do zrobienia; domknij niezrobione”).
Źródła: `AI-Wall/handoff/HANDOFF-SR-TOOLS-KONWERTER-DWC.md`, `AI-Wall/handoff/HANDOFF-SR-TOOLS-TEST-OBCE-DANE.md`,
przeglądy rund z 26–27.11, `docs/ops/2026-11-23-zaleznosci-podatne.md`.

## 1. Runda /convert z 26–27.11 (uwagi Marty Szczepanek)

| Zmiana | Commit | Rewizja produkcyjna | Sprawdzone na żywo |
|---|---|---|---|
| A: termin Darwin Core przy każdej roli i w podpowiedzi | 323c170 | abyssal-tools-00080-vj9 | tak |
| C2: eksport samych tabel (`<nazwa>-tables.zip`, bez eml.xml i meta.xml) | 8bec514 | abyssal-tools-00080-vj9 | tak, pobrany zip |
| B: kolumna z nagłówkiem-terminem DwC trafia do archiwum; wybór terminu z listy GBIF/OBIS | 8f1a8b4, f6b7905 | abyssal-tools-00082-r8b | tak, habitat w event.txt, recordedBy w occurrence.txt |

Listy terminów sprawdzone u źródła 26.11: tabele GBIF techdocs (occurrences, sampling events) i lista kontrolna OBIS manual.

## 2. Poprawki domykające (30.11)

Commit scalający `df5967b`, rewizja `abyssal-tools-00083-qr2` (wycofanie: `00082-r8b`); wdrożona z testem wydajności (przeszedł). Na żywo (/check, plik wymyślony): „−2.5” czytane jako liczba; przy głębokościach 0 i −4144 tekst mówi o brakującym lub nadmiarowym minusie.

Z przeglądu odczytu długiego arkusza eMoF i trybu „plik już w Darwin Core”:
- `CONV-EMOF-EVENT-DIFFERS` (ostrzeżenie): wiersz eMoF wskazuje wystąpienie z innego zdarzenia niż jego eventID; pomiar idzie do wskazanego wystąpienia.
- `CONV-EMOF-VALUE-NOT-NUMBER` (ostrzeżenie): wartość wyglądająca na liczbę, która nią nie jest („1,25” jako tekst, „<0,5”); zapisana tak, jak w pliku.
- Tryb „plik już w Darwin Core”: kolumna samych godzin z Excela zapisuje się jako „10:30”, a nie „1899-12-30T10:30”.
- Wiersz płaskiego arkusza z pomiarem bez wystąpienia: zachowanie było już poprawne (rejestr podaje powód), dodany test.
- Powtórzone identyczne wiersze pomiarów: bez zmiany (decyzja: mogą być prawdziwymi pomiarami osobników).

Z pozostałości „Zostaje (LOW)” handoffu konwertera (linie 499–507):
- Wspólny parser liczb czyta „−2” (U+2212) jak „-2”; tylko znak na początku liczby.
- `/check` proponuje rolę kodu próbki dla niemieckich nagłówków („Nr. der Probe”, „Probennummer” …); jedna wspólna lista z `/convert`.
- Profil: głębokość odrzucona za zapis wykładniczy nie tworzy już identyfikatora poziomu.
- Zadeklarowany kod P01 `SDN:P01::MBANZZZZ` czytany jako głębokość stanowiska.

Decyzja Michała 30.11, punkt 5:
- `ROW-DEPTH-MIN-MAX`: gdy jedna głębokość jest ujemna, a druga zero lub dodatnia, tekst mówi, że bardziej prawdopodobny jest brak lub nadmiar minusa. Wartość nie jest zmieniana.

Test powtórki: 3360 nagranych wywołań, 2 różnice, obie zamierzone (G3: odrzucona komórka `1e-2` nie tworzy poziomu `…:0.01cmbsf`).

## 3. Zależności

Stan z `docs/ops/2026-11-23-zaleznosci-podatne.md`: na produkcji od 23.11 (00078-hvw); `npm audit` 30.11: 0 podatności. Nic otwartego.

## 4. Gałęzie (werdykt, nie kasowane)

- `origin/convert-reveal`, `origin/convert-reveal-2`: wchłonięte przez main pod innymi hashami (139cc8a, 549d06e, 368dbb8).
- `origin/convert-envfix` (680a14f, „part 2: long layout”): zastąpiona inną implementacją w `src/core/convert/pivot.ts` z własnymi regułami i testami; zbędna.

## 5. Decyzje Michała 30.11

1. Deklarowana data w /convert (odwrócenie rozstrzygnięcia z 13.11 przez sesję AI-Wall 18.11): **zostaje propozycja sesji AI-Wall**.
2. Dziesięć reguł „pokaż” → „zaakceptuj” z rundy 4 i blokada tekstu w kolumnie liczebności: **zostają**.
3. Uprawnienie `delete_repo` na tokenie `gh`: **zdjęte** (sprawdzone `gh auth status` 30.11).
4. P17 (znana nazwa kolumny wyłącza test arkusza obróconego): **czekać** na zgłoszenia użytkowników.
5. P21 (tekst `ROW-DEPTH-MIN-MAX`): **zrobione**, punkt 2 wyżej.
6. P22 (zmiana znaku długości w obrębie stanowiska, plik a07b): **propozycja przedstawiona**, czeka na odpowiedź — wykrywanie „lustrzanego odbicia” (lat, −lon) do 10 km od skupiska innych wierszy, mniejszość ≤ 20%, bez |lon| < 1° i |lon| > 175°; wdrożenie tylko gdy na zbiorze wzorcowym i korpusie VPS odpala się wyłącznie przy realnej zmianie znaku.
7. Pełny przepływ „declare-first” (gałąź `1eec1b9`): **nie wznawiać**.
8. Kroki 1–8 przeróbki rdzenia /convert: **zostawić** (krok 0 zrobiony).
9. Test wydajności przy wdrożeniu: **przywrócony** (wdrożenie bez `SKIP_PERF`). Proponowanie pojedynczych słów (habitat, locality) jako terminów tylko w arkuszu Darwin Core: bez zmian.

## 6. Co zostaje i kto

- P22: odpowiedź Michała na propozycję (pkt 5.6).
- P17, P19, P20 (część), problemy 6 i 8 z audytu obcych danych: czekają na zgłoszenia użytkowników (decyzja 02.11, potwierdzona 30.11 dla P17).
- Sprawdzenie „?C” w BioCheck przez IPT (handoff konwertera, etap 7): niewykonalne bez dostępu do IPT; bajty „°C” w archiwum są poprawnym UTF-8, to błąd wyświetlania BioCheck.
- Kolumna jakości obok synonimu („O2 quality” przy „Oxygen”): nierozpoznana, ale nie cicha (trafia do kandydatów na takson); bez zmiany, bo nowe zgadywanie ról z nazw jest wykluczone decyzją 02.11.

## 7. README: znaczniki źródła na linkach (zadanie A1, plan popularności 30.11)

Commit 69c436b. README miał jeden link do serwisu (linia 3, goły adres `https://tools.something-rare.com`). Teraz jest to link
`[tools.something-rare.com](https://tools.something-rare.com/?utm_source=github&utm_medium=readme&utm_campaign=tools-repo)`.
Link do `https://something-rare.com` w README nie występuje; wzmianka „something-rare.com” w zastrzeżeniu o znaku towarowym nie jest linkiem
i została bez zmian. Kod strony, CITATION.cff, .zenodo.json i odznaki DOI nietknięte.
