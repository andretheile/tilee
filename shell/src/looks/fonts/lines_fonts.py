# Makes the font of the look `lines`, "Atkinson Tilee", as Latin and as Latin Extended-A, from the files
# of an npm package.
#
#     npm pack @fontsource-variable/atkinson-hyperlegible-next@5.3.1
#     tar xzf fontsource-variable-atkinson-hyperlegible-next-5.3.1.tgz --one-top-level=atkinson
#     python3 lines_fonts.py atkinson/package/files
#
# It needs fonttools and brotli and writes into this folder. The weights are kept from 400 to 700,
# which is all the look draws, and the second file to the letters of Central Europe and Turkey.

import io
import sys
from pathlib import Path

from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

# Central Europe and Turkey, with Romanian's commas and the capital sharp s.
EXTENDED = [*range(0x100, 0x180), *range(0x218, 0x21C), 0x1E9E]
FAMILY = 'Atkinson Tilee'

options = Options()
options.hinting = False
options.flavor = 'woff2'
# Figures of one width too, for what stands in columns.
options.layout_features += ['tnum']

for part, signs in (('latin', None), ('latin-ext', EXTENDED)):
    name = f'atkinson-hyperlegible-next-{part}-wght-normal.woff2'
    font = instantiateVariableFont(TTFont(Path(sys.argv[1]) / name), {'wght': (400, 700)})
    # Written and read once, so that every table knows the font as it is now.
    plain = io.BytesIO()
    font.flavor = None
    font.save(plain)
    plain.seek(0)
    font = TTFont(plain)
    subset = Subsetter(options)
    subset.populate(unicodes=signs or list(font.getBestCmap()))
    subset.subset(font)
    # A changed copy goes by a name of its own; the copyright line stays.
    for record in font['name'].names:
        if record.nameID in (1, 3, 4, 6, 16):
            record.string = FAMILY.replace(' ', '') if record.nameID == 6 else FAMILY
    font.flavor = 'woff2'
    font.save(Path(__file__).with_name(f'atkinson-tilee{"-ext" if signs else ""}.woff2'))
