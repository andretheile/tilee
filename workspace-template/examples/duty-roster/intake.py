#!/usr/bin/env python3
"""Reads the month's roster for this tile: bin/board data propose <widget> --file <path>.

In, as JSON on standard input: { "file": path, "name": its name, "data": the tile's data now, or null }.
Out: { "data": the whole new data, "unsure": [...] }, or { "refuse": "one sentence" }.
It runs without a network, secrets or the database, sees only this folder and the one file, and has 60
seconds. It writes nothing: the user sees what would change and takes it over.

Who owns what in the data: a day's `code` and `label` come from the roster, and only they are replaced.
`name`, `codes` and a day's `note` are typed in the tile, and stay.
"""
import json
import os
import re
import sys
from calendar import month_abbr, monthrange

from python_calamine import CalamineError, CalamineWorkbook

GERMAN = os.environ.get("BOARD_LANGUAGE") == "de"
MONTHS = [("januar", "january", "jan"), ("februar", "february", "feb"), ("märz", "march", "mar"), ("april", "apr"),
          ("mai", "may"), ("juni", "june", "jun"), ("juli", "july", "jul"), ("august", "aug"),
          ("september", "sep"), ("oktober", "october", "okt", "oct"), ("november", "nov"), ("dezember", "december", "dez", "dec")]
# What the codes mean, as the user said when the tile was made. From then on the tile's own list counts.
FIRST_CODES = [
    {"id": "F", "name": "Early", "from": "07:00", "to": "15:30"},
    {"id": "S", "name": "Late", "from": "14:00", "to": "22:30"},
    {"id": "N", "name": "Night", "from": "22:00", "to": "07:30"},
]


def refuse(english, german):
    print(json.dumps({"refuse": german if GERMAN else english}, ensure_ascii=False))
    sys.exit(0)


def text(value):
    """A cell as text: 8.0 is the code "8"."""
    return str(int(value)) if isinstance(value, float) and value.is_integer() else str(value).strip()


def month_in(words):
    """(year, month) named in a line such as "Dienstplan Januar 2027" or "roster 2027-01", or None."""
    line = words.lower()
    number = re.search(r"\b(20\d\d)[-_./](0?[1-9]|1[0-2])\b", line)
    if number:
        return int(number[1]), int(number[2])
    year = re.search(r"\b(20\d\d)\b", line)
    for n, names in enumerate(MONTHS, 1):
        if year and any(re.search(rf"\b{name}\b", line) for name in names):
            return int(year[1]), n
    return None


def days_row(row):
    """{ column: day } where a row holds the days of a month in a line, 1, 2, 3 …, or None."""
    found, day = {}, 1
    for column, value in enumerate(row):
        if text(value).rstrip(".") == str(day):
            found[column] = day
            day += 1
    return found if day > 28 else None


def same_name(cell, name):
    """ "Sommer, Robin" is "Robin Sommer"."""
    words = lambda s: sorted(re.findall(r"\w+", s.casefold()))
    return bool(words(name)) and words(cell) == words(name)


def label(date, code):
    """What the user's card calls a day that changes: "5 Jan S"."""
    month, day = int(date[5:7]), int(date[8:])
    return f"{day}.{month}. {code}" if GERMAN else f"{day} {month_abbr[month]} {code}"


def main():
    given = json.load(sys.stdin)
    data = given["data"] or {}
    name = str(data.get("name") or "").strip()
    if not name:
        refuse("Open the tile and type whose line of the roster it should read, then add the file again.",
               "Öffne die Kachel und trag ein, wessen Zeile im Plan sie lesen soll. Füg die Datei dann noch einmal hinzu.")
    try:
        book = CalamineWorkbook.from_path(given["file"])
        sheets = [(sheet, book.get_sheet_by_name(sheet).to_python(skip_empty_area=False)) for sheet in book.sheet_names]
    except CalamineError:
        refuse("This file cannot be read as a spreadsheet.", "Diese Datei lässt sich nicht als Tabelle lesen.")

    months, read = {}, False
    for title, rows in sheets:
        head = next((n for n, row in enumerate(rows) if days_row(row)), None)
        if head is None:
            continue
        read = True
        # The month stands above the days, in the sheet's name or in the file's.
        above = [text(cell) for row in rows[:head] for cell in row if cell != ""]
        month = next(filter(None, map(month_in, [*above, title, given["name"]])), None)
        line = next((row for row in rows[head + 1:] if any(same_name(text(cell), name) for cell in row[:3])), None)
        if month is None or line is None:
            continue
        last = monthrange(*month)[1]
        months[month] = {f"{month[0]}-{month[1]:02}-{day:02}": text(line[column])
                         for column, day in days_row(rows[head]).items() if day <= last and column < len(line) and text(line[column])}
    if not read:
        refuse("This is no duty roster: no line has the days of a month.", "Das ist kein Dienstplan: In keiner Zeile stehen die Tage eines Monats.")
    if not months:
        refuse(f"This roster has no line for {name}, or does not say its month.", f"In diesem Plan steht keine Zeile für {name}, oder der Monat fehlt.")

    # Only the roster's months are replaced, and of each day only its code: a note on it stays.
    days = {day["id"]: day for day in data.get("days", [])}
    for (year, month), codes in months.items():
        for date in [d for d in days if d.startswith(f"{year}-{month:02}-") and d not in codes]:
            if days[date].get("note"):
                days[date] = {**days[date], "code": "", "label": label(date, "–")}
            else:
                del days[date]
        for date, code in codes.items():
            days[date] = {**days.get(date, {"id": date}), "code": code, "label": label(date, code)}

    codes = data.get("codes") or FIRST_CODES
    known = {code["id"] for code in codes}
    # Never guessed: a code without a meaning is said, and the user says what it is.
    unsure = [code for month in months.values() for code in month.values() if code not in known]
    whole = {**data, "name": name, "days": sorted(days.values(), key=lambda day: day["id"]), "codes": codes}
    print(json.dumps({"data": whole, "unsure": list(dict.fromkeys(unsure))}, ensure_ascii=False))


main()
