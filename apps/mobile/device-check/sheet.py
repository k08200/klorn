import base64, glob, io, sys
from PIL import Image
files = sorted(glob.glob(sys.argv[1] + "/*.png")); per = 10
for s in range(0, len(files), per):
    ims = [Image.open(f).convert("RGB") for f in files[s : s + per]]
    ims = [i.resize((int(i.width * 640 / i.height), 640) if i.height > i.width else (640, int(i.height * 640 / i.width))) for i in ims]
    w = max(i.width for i in ims) + 6; out = Image.new("RGB", (w * 5, 1292), "#888")
    for k, im in enumerate(ims): out.paste(im, ((k % 5) * w, (k // 5) * 646))
    b = io.BytesIO(); out.save(b, "JPEG", quality=62); t = base64.b64encode(b.getvalue()).decode()
    print("SHEETNAMES", s, [f.split("/")[-1] for f in files[s : s + per]])
    for k in range(0, len(t), 4000): print(f"SHEET{s:03d}|{t[k:k+4000]}")
