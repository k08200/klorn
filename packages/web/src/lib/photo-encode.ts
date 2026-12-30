/**
 * Turns the picked file into the small square the server takes. Drawing it
 * anew leaves the camera's data (place, time, device) behind.
 */

import {
  cropSquare,
  outputSide,
  PHOTO_MAX_BYTES,
  PHOTO_QUALITIES,
  type PhotoCrop,
} from "./profile-photo";

/** The decoded picture, turned the way the camera meant it. Rejects for a file that is not one. */
export function decodePhoto(file: Blob): Promise<ImageBitmap> {
  return createImageBitmap(file, { imageOrientation: "from-image" });
}

export function drawPhoto(
  canvas: HTMLCanvasElement,
  picture: ImageBitmap,
  crop: PhotoCrop,
  side: number,
): void {
  canvas.width = side;
  canvas.height = side;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no 2d canvas");
  const square = cropSquare(picture.width, picture.height, crop);
  // A see-through picture gets white behind it: JPEG would make it black.
  context.fillStyle = "#fff";
  context.fillRect(0, 0, side, side);
  context.imageSmoothingQuality = "high";
  context.drawImage(picture, square.x, square.y, square.side, square.side, 0, 0, side, side);
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

export async function encodePhoto(picture: ImageBitmap, crop: PhotoCrop): Promise<Blob> {
  const canvas = document.createElement("canvas");
  const { side } = cropSquare(picture.width, picture.height, crop);
  drawPhoto(canvas, picture, crop, outputSide(side));
  // A browser that cannot write WebP (Safari) answers PNG instead.
  const probe = await toBlob(canvas, "image/webp", PHOTO_QUALITIES[0]);
  const type = probe?.type === "image/webp" ? "image/webp" : "image/jpeg";
  for (const quality of PHOTO_QUALITIES) {
    const blob = await toBlob(canvas, type, quality);
    if (blob && blob.type === type && blob.size <= PHOTO_MAX_BYTES) return blob;
  }
  throw new Error("the picture does not fit");
}
