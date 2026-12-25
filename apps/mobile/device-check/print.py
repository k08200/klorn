import base64, glob, io, sys
from PIL import Image
for f in sorted(glob.glob(sys.argv[1] + "/*.png")):
    i = Image.open(f).convert("RGB"); i = i.resize((540, round(i.height * 540 / i.width)), Image.LANCZOS)
    b = io.BytesIO(); i.save(b, "JPEG", quality=80); t = base64.b64encode(b.getvalue()).decode(); n = f.split("/")[-1][:-4]
    for k in range(0, len(t), 6000): print(f"IMG|{n}|{t[k:k+6000]}")
