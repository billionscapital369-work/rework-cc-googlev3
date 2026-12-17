export async function encodeImageFileToDataUrl(
  file: File,
  maxDimensionPx: number = 512,
  maxDataUrlChars: number = 420_000,
): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Select a valid PNG, JPEG, or WebP image.');
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Unable to read image file.'));
      el.src = objectUrl;
    });

    const scale = Math.min(1, maxDimensionPx / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas image processing is unavailable.');
    ctx.drawImage(img, 0, 0, width, height);

    const qualities = [0.85, 0.72, 0.58, 0.42];
    for (const q of qualities) {
      const dataUrl = canvas.toDataURL('image/jpeg', q);
      if (dataUrl.length <= maxDataUrlChars) {
        return dataUrl;
      }
    }
    throw new Error('Image exceeds maximum compressed size limit.');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
