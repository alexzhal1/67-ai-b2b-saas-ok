import csv
from dataclasses import replace
from io import StringIO

from .scenarios import POINT_NAMES_RU, POINTS, Scenario, Zone

MAX_CSV_SIZE = 16_384
MAX_COUNT = 99_999
REQUIRED_COLUMNS = {"district", "ready", "demand"}
OPTIONAL_COLUMNS = {"depleted"}
COLUMNS = ("district", "ready", "demand", "depleted")
RU_COLUMNS = ("район", "готовые", "спрос", "разряженные")
COLUMN_ALIASES = dict(zip(RU_COLUMNS, COLUMNS))


def csv_template(scenario: Scenario, language: str = "en") -> str:
    stream = StringIO()
    russian = language == "ru"
    writer = csv.writer(stream, delimiter=";" if russian else ",")
    writer.writerow(RU_COLUMNS if russian else COLUMNS)
    for zone in scenario.zones:
        name = POINT_NAMES_RU[zone.node] if russian else POINTS[zone.node].name
        writer.writerow((name, zone.ready, zone.demand, zone.depleted))
    return "\ufeff" + stream.getvalue()


def custom_scenario(base: Scenario, contents: str, language: str = "en") -> Scenario:
    def localized(english, russian):
        return russian if language == "ru" else english

    contents = contents.removeprefix("\ufeff")
    if not contents.strip():
        raise ValueError(localized("The CSV file is empty.", "CSV-файл пуст."))

    first_line = next(line for line in contents.splitlines() if line.strip())
    delimiter = ";" if ";" in first_line and "," not in first_line else ","
    reader = csv.reader(StringIO(contents), delimiter=delimiter, strict=True)
    known = {POINTS[zone.node].name.casefold(): zone.node for zone in base.zones}
    known.update((POINT_NAMES_RU[zone.node].casefold(), zone.node) for zone in base.zones)
    zones = {}

    try:
        header = next((row for row in reader if any(cell.strip() for cell in row)), [])
        columns = [name.strip().casefold() for name in header]
        columns = [COLUMN_ALIASES.get(name, name) for name in columns]
        allowed = REQUIRED_COLUMNS | OPTIONAL_COLUMNS
        if (len(columns) != len(set(columns)) or not REQUIRED_COLUMNS.issubset(columns)
                or set(columns) - allowed):
            raise ValueError(localized(
                "Use the columns district, ready, demand and optionally depleted. Download the template for an example.",
                "Укажите столбцы «район», «готовые», «спрос» и при необходимости «разряженные». Скачайте шаблон для примера.",
            ))

        for row in reader:
            if not row or not any(cell.strip() for cell in row):
                continue
            line = reader.line_num
            if len(row) != len(columns):
                raise ValueError(localized(f"Line {line}: expected {len(columns)} columns, found {len(row)}.",
                                           f"Строка {line}: ожидается {len(columns)} столбцов, найдено {len(row)}."))
            values = dict(zip(columns, (cell.strip() for cell in row)))
            district = values["district"]
            node = known.get(district.casefold())
            if node is None:
                raise ValueError(localized(
                    f"Line {line}: unknown district '{district}'. Use a district name from the template.",
                    f"Строка {line}: неизвестный район «{district}». Используйте название из шаблона.",
                ))
            if node in zones:
                raise ValueError(localized(f"Line {line}: {POINTS[node].name} appears more than once.",
                                           f"Строка {line}: район «{POINT_NAMES_RU[node]}» уже указан."))
            counts = [
                read_count(values["ready"], "ready", line, language),
                read_count(values["demand"], "demand", line, language),
                read_count(values.get("depleted") or "0", "depleted", line, language),
            ]
            zones[node] = Zone(node, *counts)
    except csv.Error as error:
        raise ValueError(localized(
            f"Line {reader.line_num}: the CSV could not be read. Check quotes and separators.",
            f"Строка {reader.line_num}: не удалось прочитать CSV. Проверьте кавычки и разделители.",
        )) from error

    if not zones:
        raise ValueError(localized("Add at least one district row below the header.", "Добавьте хотя бы один район под заголовками."))
    return replace(base, zones=tuple(zones[zone.node] for zone in base.zones if zone.node in zones))


def read_count(value, column, line, language):
    if not value.isascii() or not value.isdecimal() or len(value) > 12 or int(value) > MAX_COUNT:
        if language == "ru":
            column = RU_COLUMNS[COLUMNS.index(column)]
            raise ValueError(f"Строка {line}: «{column}» должно быть целым числом от 0 до 99 999.")
        raise ValueError(f"Line {line}: '{column}' must be a whole number from 0 to {MAX_COUNT:,}.")
    return int(value)
