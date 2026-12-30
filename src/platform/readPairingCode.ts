// Capture is requested by the OS chooser only after an explicit tap.
export async function readPairingCode(photo: File) {
  if (photo.size > 20 * 1024 * 1024) throw Error('图片太大，请靠近二维码重新拍照');
  const image = new Image();
  const url = URL.createObjectURL(photo);
  try {
    image.src = url;
    await image.decode();
    const scale = Math.min(1, 2000 / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw Error('当前设备不支持识别二维码，请使用配对码');
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const { default: scan } = await import('jsqr');
    const result = scan(
      ctx.getImageData(0, 0, canvas.width, canvas.height).data,
      canvas.width,
      canvas.height,
    );
    if (!result) throw Error('没有识别到配对码，请正对二维码重新拍照');
    return result.data;
  } finally {
    URL.revokeObjectURL(url);
  }
}
