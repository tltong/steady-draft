const maxPhotoBytes = 600_000;
const maxUploadBytes = 12 * maxPhotoBytes + 128_000;

export async function readPhotoForm(request: Request) {
  const declaredSize = Number(request.headers.get("content-length"));
  if (!request.body || declaredSize > maxUploadBytes) return null;

  const reader = request.body.getReader();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    size += next.value.byteLength;
    if (size > maxUploadBytes) {
      await reader.cancel();
      return null;
    }
    parts.push(next.value);
  }
  return new Response(new Blob(parts), {
    headers: { "Content-Type": request.headers.get("content-type") ?? "" },
  }).formData().catch(() => null);
}

export async function validPhoto(photo: File) {
  if (photo.size > maxPhotoBytes || photo.size < 16) return false;
  const bytes = new Uint8Array(await photo.slice(0, 12).arrayBuffer());
  if (photo.type === "image/jpeg") return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (photo.type === "image/png") return [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value);
  return photo.type === "image/webp" && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
}
