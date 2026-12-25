// A picture the user picked as the app's background, made storable: drawn onto a canvas at most
// BACKGROUND_MAX_PX wide and handed back as a JPEG data URL, so a 12-megapixel photo becomes a
// few hundred kilobytes that fit the persisted UI store (and reload instantly from it). JPEG
// because a background has no transparency to keep; ~0.82 because at this size the artifacts are
// invisible behind the interface either way.
export const BACKGROUND_MAX_PX = 1920;

export async function fileToBackground(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, BACKGROUND_MAX_PX / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  return canvas.toDataURL("image/jpeg", 0.82);
}
