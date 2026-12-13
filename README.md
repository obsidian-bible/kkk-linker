# KKK Linker

Wtyczka do Obsidiana do linkowania odniesień do Katechizmu Kościoła Katolickiego (KKK). Wzorowana na `bible-fragment-linker`, ale dostosowana do struktury numerów KKK.

## Wymagania

- Obsidian 1.0.0+.
- W vaultcie katalog z plikami KKK (domyślnie `KKK/`), np.:
  - `KKK 1-25.md`, `KKK 422-682.md` — pliki zakresowe,
  - `KKK 26.md`, `KKK 1076.md` — pliki z pojedynczym numerem.
- Wewnątrz plików nagłówki numerów w formacie `###### **KKK 1**` lub `###### **2052**` (oba warianty są obsługiwane).
Powyzsze wymagania sa spelnione na Vulcie zawierajacym KKK - do pobrania z https://github.com/obsidian-bible/obsidianbible

Wtyczka nie wymaga zewnętrznych bibliotek ani internetu.


## Instalacja

Skopiuj do `<vault>/.obsidian/plugins/kkk-linker/`:

- `main.js`
- `manifest.json`
- `styles.css`
- `data.json` (opcjonalnie)
- `LICENSE` (GPL-3.0)

Uruchom ponownie Obsidiana i włącz **KKK Linker** w ustawieniach wtyczek społeczności.

## Komendy

| Komenda | Co robi |
| --- | --- |
| **Insert KKK link** | Otwiera modal, przyjmuje numer lub zakres KKK i wstawia wikilink w miejscu kursora. |
| **Ensure KKK range (no insert)** | Jak wyżej, ale nic nie wstawia do notatki — tylko zapewnia link/zakres. |
| **Link all KKK references in active note** | Zamienia rozpoznane odniesienia `KKK ...` w całej aktywnej notatce. Domyślnie tworzy kopię zapasową przed zmianą. |
| **Restore note from last backup** | Przywraca notatkę z ostatniej kopii i cofa tylko zmiany w pliku zakresów dopisane przez tę zamianę. |

## Ustawienia

| Ustawienie | Domyślnie | Opis |
| --- | --- | --- |
| Folder KKK | `KKK` | Jedyny katalog źródeł. Plik zakresów jest szukany/tworzony jako `KKK_zakresy.md` w tym folderze. |
| Kopia zapasowa przed zamianą | włączona | Zapisuje `<notatka>.md.bak` przed masową zamianą. |
| Liczba kopii zapasowych na notatkę | `1` | 1–10. Starsze sloty: `.bak.2`, `.bak.3` itd. |

## Obsługiwane formaty

### Pojedynczy numer

Wejście: `KKK 114`, `KKK, 114`, `por. KKK 114`.

Wynik: bezpośredni link do nagłówka numeru w odpowiednim pliku źródłowym, np.:

```md
KKK [[KKK 50-141#**KKK 114**|114]]
```

Wtyczka używa rzeczywistego tekstu kotwicy z nagłówka źródłowego (np. `**KKK 114**` albo `**2052**`).

### Zakres

Wejście: `KKK 571-572`, `KKK, 571–572`.

Zachowanie:

1. Jeśli zakres istnieje w `KKK_zakresy.md` jako nagłówek `### 571-572`, wstawiany jest link:
   ```md
   KKK [[KKK_zakresy#571-572|571-572]]
   ```
2. Jeśli nie istnieje, wtyczka dopisuje sekcję na końcu `KKK_zakresy.md` i dopiero wtedy wstawia link.

Format tworzonej sekcji:

```md
### 571-572

[[KKK 422-682#**KKK 571**|571]]
[[KKK 422-682#**KKK 572**|572]]
```

Zakresy mogą przechodzić przez granice plików źródłowych (np. `25-27`), jeśli wszystkie numery mają nagłówki w plikach KKK.

### Forma złożona

Wejście: `KKK 114-115, 117`, `KKK, 362–365, 367`.

Wynik: każda część jest rozwiązywana osobno (pojedynczy numer → link do źródła, zakres → link do `KKK_zakresy`), a całe dopasowanie jest zamieniane na połączone linki z prefiksem `KKK`, np.:

```md
KKK [[KKK_zakresy#114-115|114-115]], [[KKK 50-141#**KKK 117**|117]]
```

## Kopia zapasowa i przywracanie

- Przed masową zamianą (gdy włączone) tworzona jest kopia notatki: `<nazwa>.md.bak`.
- Wraz z kopią zapisywany jest cache zmian w pliku zakresów:
  - nowo utworzone pliki zakresów,
  - sekcje dopisane do istniejącego pliku zakresów (stan przed/po).
- **Restore note from last backup**:
  1. przywraca treść notatki z kopii,
  2. usuwa plik zakresów utworzony przez tę zamianę tylko jeśli jego treść nie zmieniła się od tamtej pory,
  3. cofa dopisaną sekcję tylko jeśli plik zakresów nie został zmieniony po zamianie.
- Istniejące wcześniej zakresy nie są usuwane. Zmienione ręcznie pliki zakresów są pomijane i raportowane.

## Ochrona i idempotencja

Masowe linkowanie pomija:

- istniejące wikilinki `[[...]]`,
- linki Markdown `[tekst](url)`,
- kod inline/blokowy w backtickach,
- komentarze Obsidian `%% ... %%`,
- nagłówki Markdown,
- frontmatter YAML.

W tabelach Obsidiana znak `|` w wstawianym linku jest escapowany jako `\|`.

Drugie uruchomienie na już zlinkowanej notatce nie powinno wprowadzać zmian.

## Ograniczenia i przypadki brzegowe

- **Brak numeru w źródłach**: odniesienie jest pomijane, a błąd trafia do konsoli/podsumowania. Wtyczka nie tworzy błędnych linków.
- **Niekompletny zakres**: jeśli choć jeden numer z zakresu nie ma nagłówka w źródłach, zakres nie jest tworzony ani linkowany.
- **Wykrywanie odniesień**: obsługuje proste i złożone formy, np. `KKK 114`, `KKK 571-572`, `KKK 114-115, 117`, `KKK, 362–365, 367` (części rozdzielone przecinkiem/średnikiem/kropką, jeśli po separatorze jest kolejny numer). Całe dopasowanie jest zamieniane na połączone linki.
- **Zakresy w tekście**: zamiana działa na odniesienia w treści; istniejące linki `[[KKK_zakresy#...]]` i `[[KKK ...#...]]` są chronione.
- **Plik zakresów**: domyślnie `KKK_zakresy.md` w folderze KKK; linki do zakresów używają nazwy `KKK_zakresy` zgodnej z istniejącym stylem vaultu.

## Testy

Testy nie wymagają Obsidiana (mock modułu `obsidian` + wirtualny vault oparty o prawdziwe pliki `KKK/`).

```bash
node --check plugins/kkk-linker/main.js
node kopie_z_tmp/test_plugin_kkk_linker.js
```

Testy pokrywają m.in. parsowanie, mapowanie numerów (w tym nagłówki `**2052**` i numer poza nazwą pliku, jak `1877`), istniejące/nowe zakresy, zakresy przez granice plików, tabele, ochronę istniejących linków/kodu/nagłówków, idempotencję, backup/restore i rotację kopii.
