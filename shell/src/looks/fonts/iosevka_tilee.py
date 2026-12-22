# Makes "Iosevka Tilee", the text font of the look `terminal`, from Iosevka: fewer signs, and larger.
#
#     npm pack @fontsource/iosevka@5.3.1 && tar xzf fontsource-iosevka-5.3.1.tgz
#     python3 iosevka_tilee.py package/files        (needs fonttools and brotli; writes into this folder)
#
# Iosevka's Latin file is about 1 MB, as it holds every alternate form: here are Latin with its first
# extension, the common signs, arrows and line drawing, without features, 14 KB a weight. And its
# letters are narrow, half as wide as the text size: drawn 15 % larger, a line of it at the page's and
# the tiles' own sizes reads as large as in the other looks, and runs as wide as other monospaced fonts.

import sys
from pathlib import Path

from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont

SIGNS = [
    (0x20, 0x7E), (0xA0, 0x17F), (0x2010, 0x2015), (0x2018, 0x201E), (0x2020, 0x2022), (0x2026, 0x2026),
    (0x202F, 0x202F), (0x2030, 0x2030), (0x2039, 0x203A), (0x20AC, 0x20AC), (0x2190, 0x2193), (0x2212, 0x2212),
    (0x2248, 0x2248), (0x2260, 0x2260), (0x2264, 0x2265), (0x2500, 0x259F), (0x25B2, 0x25B2), (0x25BC, 0x25BC),
    (0x25CB, 0x25CB), (0x25CF, 0x25CF), (0x2713, 0x2713), (0x2717, 0x2717),
]
FAMILY = 'Iosevka Tilee'
LARGER = 1.15

options = Options()
options.layout_features = []
options.hinting = False
options.flavor = 'woff2'

for weight in (400, 700):
    font = TTFont(Path(sys.argv[1]) / f'iosevka-latin-{weight}-normal.woff2')
    subset = Subsetter(options)
    subset.populate(unicodes=[sign for first, last in SIGNS for sign in range(first, last + 1)])
    subset.subset(font)
    # The drawings stay, the square they stand in shrinks.
    font['head'].unitsPerEm = round(font['head'].unitsPerEm / LARGER)
    # A changed copy goes by a name of its own; the copyright line stays.
    for record in font['name'].names:
        if record.nameID in (1, 3, 4, 6, 16):
            record.string = FAMILY.replace(' ', '') if record.nameID == 6 else FAMILY
    font.flavor = 'woff2'
    font.save(Path(__file__).with_name(f'iosevka-tilee-{weight}.woff2'))
