/** Profile photos, the pure rules: the picture check, who sees a photo, proof of an address. */

import { describe, expect, it } from "vitest";
import { checkPhoto, MAX_PHOTO_BYTES } from "../profile-photo/image-check.js";
import { linkedAddressIsProof } from "../profile-photo/proven-addresses.js";
import { effectiveSharing, mayViewPhoto, sharingOptions } from "../profile-photo/sharing.js";
import { jpeg, PLACE_DATA, webp } from "./helpers/tiny-photos.js";

const code = (input: unknown) => {
  try {
    checkPhoto(input);
    return "ok";
  } catch (err) {
    return (err as { code?: string }).code ?? String(err);
  }
};

describe("checkPhoto", () => {
  it("keeps the picture and drops place, comments, thumbnails and trailing bytes", () => {
    for (const [input, contentType, sidePx] of [
      [jpeg(), "image/jpeg", 128],
      [webp(), "image/webp", 200],
    ] as const) {
      expect(input.includes(PLACE_DATA)).toBe(true);
      const photo = checkPhoto(input);
      expect(photo).toMatchObject({ contentType, sidePx });
      expect(photo.bytes.includes(PLACE_DATA)).toBe(false);
      expect(photo.bytes.includes("script")).toBe(false);
      expect(photo.bytes.includes("JFIF")).toBe(false);
      expect(photo.bytes.includes("profile")).toBe(false);
      // What is stored is itself a valid picture, unchanged by a second pass.
      expect(checkPhoto(photo.bytes).bytes.equals(photo.bytes)).toBe(true);
    }
  });

  it("keeps the colour segment and the whole scan of a JPEG", () => {
    const { bytes } = checkPhoto(jpeg({ seed: 3 }));
    expect(bytes.includes("Adobe-colour")).toBe(true);
    expect(bytes.subarray(-9)).toEqual(Buffer.from([3, 0xff, 0, 7, 0xff, 0xd0, 9, 0xff, 0xd9]));
  });

  it("leaves a plain WebP as it is and clears the metadata flags of an extended one", () => {
    const plain = webp({ plain: true });
    expect(checkPhoto(plain).bytes.equals(plain)).toBe(true);
    const { bytes } = checkPhoto(webp());
    expect(bytes[20]).toBe(0x10);
    expect(bytes.readUInt32LE(4)).toBe(bytes.length - 8);
  });

  it("refuses what is not a square, still picture of 32 to 256 pixels", () => {
    for (const input of [
      undefined,
      "text",
      Buffer.alloc(0),
      Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>"),
      Buffer.from("\x89PNG\r\n\x1a\n and some more bytes", "latin1"),
      jpeg({ width: 100, height: 101 }),
      jpeg({ width: 257 }),
      jpeg({ width: 31 }),
      jpeg({ width: 0 }),
      webp({ width: 300 }),
      webp({ width: 200, height: 100 }),
      webp({ animated: true }),
    ]) {
      expect(code(input)).toBe("PHOTO_INVALID");
    }
    expect(code(Buffer.concat([jpeg(), Buffer.alloc(MAX_PHOTO_BYTES)]))).toBe("PHOTO_TOO_LARGE");
  });

  it("refuses every cut-off picture without hanging or reading past the end", () => {
    const wholeJpeg = checkPhoto(jpeg()).bytes;
    const wholeWebp = checkPhoto(webp()).bytes;
    for (const whole of [wholeJpeg, wholeWebp]) {
      for (let end = 0; end < whole.length; end++) {
        expect(code(whole.subarray(0, end))).toBe("PHOTO_INVALID");
      }
    }
  });

  it("never throws anything but its own refusal on damaged bytes", () => {
    for (const whole of [jpeg(), webp()]) {
      for (let at = 0; at < whole.length; at++) {
        for (const value of [0x00, 0xff, 0x7f]) {
          const damaged = Buffer.from(whole);
          damaged[at] = value;
          expect(["ok", "PHOTO_INVALID"]).toContain(code(damaged));
        }
      }
    }
  });
});

describe("who sees a photo", () => {
  const acme = (limit: "NONE" | "COMPANY" | "KLORN") => ({ orgId: "acme", limit });
  const chosen = (sharing: "NONE" | "COMPANY" | "KLORN" | null, sharingOrgId: string | null) => ({
    sharing,
    sharingOrgId,
  });

  it("defaults to the company, and to nobody without one on the plan", () => {
    expect(effectiveSharing(null, null)).toBe("NONE");
    expect(effectiveSharing(null, acme("COMPANY"))).toBe("COMPANY");
    // An owner who allows more does not widen anyone who never chose.
    expect(effectiveSharing(null, acme("KLORN"))).toBe("COMPANY");
    expect(effectiveSharing(null, acme("NONE"))).toBe("NONE");
  });

  it("never goes past the company's limit, and comes back when the limit is raised", () => {
    const wide = chosen("KLORN", "acme");
    expect(effectiveSharing(wide, acme("KLORN"))).toBe("KLORN");
    expect(effectiveSharing(wide, acme("COMPANY"))).toBe("COMPANY");
    expect(effectiveSharing(wide, acme("NONE"))).toBe("NONE");
    expect(effectiveSharing(chosen("NONE", "acme"), acme("KLORN"))).toBe("NONE");
  });

  it("does not carry a choice made in one company out of it", () => {
    expect(effectiveSharing(chosen("KLORN", "acme"), null)).toBe("NONE");
    expect(effectiveSharing(chosen("COMPANY", "acme"), null)).toBe("NONE");
    expect(effectiveSharing(chosen("KLORN", "acme"), { orgId: "beta", limit: "KLORN" })).toBe(
      "COMPANY",
    );
    // Chosen before photos were for companies: it counts nowhere.
    expect(effectiveSharing(chosen("KLORN", null), null)).toBe("NONE");
    expect(effectiveSharing(chosen("KLORN", null), acme("KLORN"))).toBe("COMPANY");
    // "Nobody" holds everywhere.
    expect(effectiveSharing(chosen("NONE", null), acme("KLORN"))).toBe("NONE");
    expect(effectiveSharing(chosen("NONE", "acme"), null)).toBe("NONE");
  });

  it("offers only what is allowed", () => {
    expect(sharingOptions(null)).toEqual([]);
    expect(sharingOptions(acme("NONE"))).toEqual(["NONE"]);
    expect(sharingOptions(acme("COMPANY"))).toEqual(["NONE", "COMPANY"]);
    expect(sharingOptions(acme("KLORN"))).toEqual(["NONE", "COMPANY", "KLORN"]);
  });

  it("shows a company photo to colleagues only, and any photo to its owner", () => {
    const owner = { userId: "o", choice: chosen(null, null), company: acme("COMPANY") };
    expect(mayViewPhoto({ userId: "c", orgId: "acme" }, owner)).toBe(true);
    expect(mayViewPhoto({ userId: "x", orgId: "beta" }, owner)).toBe(false);
    expect(mayViewPhoto({ userId: "x", orgId: null }, owner)).toBe(false);
    const wide = { userId: "o", choice: chosen("KLORN", "acme"), company: acme("KLORN") };
    expect(mayViewPhoto({ userId: "x", orgId: "beta" }, wide)).toBe(true);
    // Never someone outside a company on the plan.
    expect(mayViewPhoto({ userId: "x", orgId: null }, wide)).toBe(false);
    const hidden = { userId: "o", choice: chosen("NONE", null), company: null };
    expect(mayViewPhoto({ userId: "x", orgId: null }, hidden)).toBe(false);
    expect(mayViewPhoto({ userId: "o", orgId: null }, hidden)).toBe(true);
  });
});

describe("which linked address is proof", () => {
  it("believes a provider only about addresses it hands out itself", () => {
    expect(linkedAddressIsProof("GOOGLE", "kim@acme.test")).toBe(true);
    expect(linkedAddressIsProof("NAVER", "kim@naver.com")).toBe(true);
    expect(linkedAddressIsProof("NAVER", "ceo@acme.test")).toBe(false);
    expect(linkedAddressIsProof("ICLOUD", "ceo@acme.test")).toBe(false);
    expect(linkedAddressIsProof("NAVER", "kim@naver.com.evil.test")).toBe(false);
  });

  it("never believes a server or a tenant the person controls", () => {
    expect(linkedAddressIsProof("IMAP", "ceo@acme.test")).toBe(false);
    expect(linkedAddressIsProof("OUTLOOK", "ceo@acme.test")).toBe(false);
    expect(linkedAddressIsProof("OUTLOOK", "kim@outlook.com")).toBe(false);
  });
});
