# Draws "Tilee Blocks", the font of a tile's figures in the look `terminal`: signs built from square
# blocks, three wide and five high, as clocks in a terminal draw them. Our own work, no other font in it.
#
#     python3 tilee_blocks.py            (needs fonttools and brotli; writes tilee-blocks.woff2 here)
#
# A block is a sixth of the text size, so at 36, 42 or 48 pixels its edges fall on whole pixels. Five
# blocks are as high as a capital of Iosevka Tilee: what is not here stands beside them in that font.

from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

# Rows from the top.
SIGNS = {
    '0': ['###', '#.#', '#.#', '#.#', '###'],
    '1': ['##.', '.#.', '.#.', '.#.', '###'],
    '2': ['###', '..#', '###', '#..', '###'],
    '3': ['###', '..#', '###', '..#', '###'],
    '4': ['#.#', '#.#', '###', '..#', '..#'],
    '5': ['###', '#..', '###', '..#', '###'],
    '6': ['###', '#..', '###', '#.#', '###'],
    '7': ['###', '..#', '..#', '..#', '..#'],
    '8': ['###', '#.#', '###', '#.#', '###'],
    '9': ['###', '#.#', '###', '..#', '###'],
    '€': ['..###', '.#...', '####.', '.#...', '..###'],
    '$': ['.####', '#.#..', '.###.', '..#.#', '####.'],
    '£': ['.###', '.#..', '###.', '.#..', '####'],
    '¥': ['#.#', '#.#', '.#.', '###', '.#.'],
    '°': ['##', '##', '..', '..', '..'],
    '%': ['#..#', '..#.', '.#..', '#..#', '....'],
    '.': ['.', '.', '.', '.', '#'],
    ',': ['..', '..', '..', '.#', '#.'],
    ':': ['.', '#', '.', '#', '.'],
    '-': ['...', '...', '###', '...', '...'],
    '+': ['...', '.#.', '###', '.#.', '...'],
    '/': ['..#', '..#', '.#.', '#..', '#..'],
}
# The same drawing under another sign: the minus and the dash of a range, and what stands for a space.
ALSO = {'−': '-', '–': '-'}
SPACES = ' \u00a0\u202f'

EM = 1008
BLOCK = EM // 6
GAP = BLOCK // 7


def drawn(rows):
    pen = TTGlyphPen(None)
    for down, row in enumerate(rows):
        for across, sign in enumerate(row):
            if sign != '#':
                continue
            left, bottom = across * BLOCK, (4 - down) * BLOCK
            right, top = left + BLOCK - GAP, bottom + BLOCK - GAP
            pen.moveTo((left, bottom))
            pen.lineTo((left, top))
            pen.lineTo((right, top))
            pen.lineTo((right, bottom))
            pen.closePath()
    return pen.glyph()


empty = TTGlyphPen(None).glyph()
glyphs = {'.notdef': empty, 'space': empty}
widths = {'.notdef': (EM // 2, 0), 'space': (2 * BLOCK, 0)}
signs = {ord(sign): 'space' for sign in SPACES}
for sign, rows in SIGNS.items():
    name = f'b{ord(sign):04X}'
    glyphs[name] = drawn(rows)
    # One block of room after each sign.
    widths[name] = ((len(rows[0]) + 1) * BLOCK, 0)
    signs[ord(sign)] = name
for sign, like in ALSO.items():
    signs[ord(sign)] = signs[ord(like)]

font = FontBuilder(EM, isTTF=True)
font.setupGlyphOrder(list(glyphs))
font.setupCharacterMap(signs)
font.setupGlyf(glyphs)
font.setupHorizontalMetrics(widths)
font.setupHorizontalHeader(ascent=EM, descent=-EM // 5)
font.setupNameTable({'familyName': 'Tilee Blocks', 'styleName': 'Regular'})
font.setupOS2(sTypoAscender=EM, sTypoDescender=-EM // 5, usWinAscent=EM, usWinDescent=EM // 5, sCapHeight=5 * BLOCK)
font.setupPost()
font.font.flavor = 'woff2'
font.save(Path(__file__).with_name('tilee-blocks.woff2'))
