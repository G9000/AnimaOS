/** Draws an inline icon as a square PNG on black, for a picture that has to
 *  be a file. Theme colours do not resolve in a detached image, so the
 *  icon's are named here. */
export async function svgToPngFile(
  svg: SVGSVGElement,
  colour: string,
  name: string,
  size = 192,
): Promise<File> {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  copy.setAttribute('width', String(size));
  copy.setAttribute('height', String(size));
  const source = new XMLSerializer()
    .serializeToString(copy)
    .replaceAll('var(--color-ink)', '#ffffff')
    .replaceAll('currentColor', colour);
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No canvas');
  context.fillStyle = '#000000';
  context.fillRect(0, 0, size, size);
  context.imageSmoothingEnabled = false;
  context.drawImage(image, 0, 0, size, size);
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/png'),
  );
  if (!blob) throw new Error('No picture');
  return new File([blob], name, { type: 'image/png' });
}
