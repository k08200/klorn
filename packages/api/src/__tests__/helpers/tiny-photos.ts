/** Made-up pictures for the profile photo tests: valid containers, no real image data. */

const segment = (marker: number, data: Buffer) => {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
};

export const PLACE_DATA = "GPS 37.5665N 126.9780E";

export function jpeg(options: { width?: number; height?: number; seed?: number } = {}): Buffer {
  const { width = 128, height = width, seed = 1 } = options;
  const frame = Buffer.alloc(15);
  frame[0] = 8;
  frame.writeUInt16BE(height, 1);
  frame.writeUInt16BE(width, 3);
  frame[5] = 3;
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe0, Buffer.from("JFIF\0thumbnail")),
    segment(0xe1, Buffer.from(`Exif\0\0${PLACE_DATA}`)),
    segment(0xee, Buffer.from("Adobe-colour")),
    segment(0xdb, Buffer.alloc(65, seed)),
    segment(0xc0, frame),
    segment(0xfe, Buffer.from(PLACE_DATA)),
    segment(0xda, Buffer.alloc(10, 1)),
    // Entropy-coded data with a stuffed byte and a restart marker.
    Buffer.from([seed, 0xff, 0x00, 7, 0xff, 0xd0, 9]),
    Buffer.from([0xff, 0xd9]),
    Buffer.from(`after the picture <script>${PLACE_DATA}</script>`),
  ]);
}

const chunk = (name: string, data: Buffer) => {
  const head = Buffer.alloc(8);
  head.write(name, 0, "latin1");
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
};

function riff(...chunks: Buffer[]): Buffer {
  const body = Buffer.concat([Buffer.from("WEBP"), ...chunks]);
  const head = Buffer.alloc(8);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

export function webp(
  options: { width?: number; height?: number; animated?: boolean; plain?: boolean } = {},
): Buffer {
  const { width = 200, height = width, animated = false, plain = false } = options;
  const image = Buffer.alloc(33, 5);
  image.set([0x10, 0, 0, 0x9d, 0x01, 0x2a]);
  image.writeUInt16LE(width, 6);
  image.writeUInt16LE(height, 8);
  if (plain) return riff(chunk("VP8 ", image));
  const extended = Buffer.alloc(10);
  // EXIF, XMP, ICC and alpha flags.
  extended[0] = 0x3c | (animated ? 0x02 : 0);
  extended.writeUIntLE(width - 1, 4, 3);
  extended.writeUIntLE(height - 1, 7, 3);
  return riff(
    chunk("VP8X", extended),
    chunk("ICCP", Buffer.from("profile")),
    chunk("VP8 ", image),
    chunk("EXIF", Buffer.from(PLACE_DATA)),
    chunk("XMP ", Buffer.from(PLACE_DATA)),
  );
}
