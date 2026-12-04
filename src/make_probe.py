"""Generate the neutral, offline visual acceptance card. The recipient needs no Python."""
from pathlib import Path
import os
from PIL import Image,ImageDraw,ImageFont
out=Path(__file__).resolve().parents[1]/"assets"/"visual-check.png"
im=Image.new("RGB",(520,270),"#f5f7fa");d=ImageDraw.Draw(im)
d.rounded_rectangle((12,12,508,258),radius=22,fill="white",outline="#cdd7e1",width=2)
d.ellipse((126,36,202,112),fill="#1773c7")
d.polygon(((348,31),(395,111),(301,111)),fill="#e98b25")
font=ImageFont.truetype(str(Path(os.environ["SystemRoot"])/"Fonts"/"consolab.ttf"),76)
d.text((260,186),"K7F3",font=font,fill="#172c40",anchor="mm",stroke_width=0)
im.save(out,optimize=True)
print(out.name,out.stat().st_size)

