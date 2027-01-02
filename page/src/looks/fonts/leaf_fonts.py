# Makes the fonts of the look `leaf`: "Besley Tilee" for titles and figures and "Libre Franklin Tilee"
# for the text, each as Latin and as Latin Extended-A, from the files of two npm packages.
#
#     npm pack @fontsource-variable/besley@5.3.1 && tar xzf fontsource-variable-besley-5.3.1.tgz --one-top-level=besley
#     npm pack @fontsource-variable/libre-franklin@5.3.1 && tar xzf fontsource-variable-libre-franklin-5.3.1.tgz --one-top-level=libre-franklin
#     python3 leaf_fonts.py besley/package/files libre-franklin/package/files
#
# It needs fonttools and brotli and writes into this folder. Besley is kept at one weight and Libre
# Franklin from 400 to 700, which is all the look draws: 66 KB in place of 110. Besley's own line is
# 1.7 times its size, half of it empty: here it is as high as Libre Franklin's, so that a title fits
# where the text does.

import io
import sys
from pathlib import Path

from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

# Central Europe and Turkey, with Romanian's commas and the capital sharp s.
EXTENDED = [*range(0x100, 0x180), *range(0x218, 0x21C), 0x1E9E]

options = Options()
options.hinting = False
options.flavor = 'woff2'


def make(folder: str, name: str, family: str, weight, line=None) -> None:
    for part, signs in (('latin', None), ('latin-ext', EXTENDED)):
        font = instantiateVariableFont(TTFont(Path(folder) / f'{name}-{part}-wght-normal.woff2'), {'wght': weight})
        # Written and read once, so that every table knows the font as it is now.
        plain = io.BytesIO()
        font.flavor = None
        font.save(plain)
        plain.seek(0)
        font = TTFont(plain)
        subset = Subsetter(options)
        subset.populate(unicodes=signs or list(font.getBestCmap()))
        subset.subset(font)
        if line:
            above, below = (round(share * font['head'].unitsPerEm) for share in line)
            font['hhea'].ascent, font['hhea'].descent = above, -below
            font['OS/2'].sTypoAscender, font['OS/2'].sTypoDescender = above, -below
            font['OS/2'].usWinAscent, font['OS/2'].usWinDescent = above, below
        # A changed copy goes by a name of its own; the copyright line stays.
        for record in font['name'].names:
            if record.nameID in (1, 3, 4, 6, 16):
                record.string = family.replace(' ', '') if record.nameID == 6 else family
        font.flavor = 'woff2'
        font.save(Path(__file__).with_name(f'{name}-tilee{"-ext" if signs else ""}.woff2'))


make(sys.argv[1], 'besley', 'Besley Tilee', 750, line=(0.97, 0.27))
make(sys.argv[2], 'libre-franklin', 'Libre Franklin Tilee', (400, 700))
