import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@ui-sdk/react/button';
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@ui-sdk/react/dialog';
import { PhosphorIcon } from '../PhosphorIcon';
import type { Diagram } from './diagram';

const zoomSteps = [1, 1.5, 2, 3, 4, 6, 8];

async function savePng(img: HTMLImageElement, { width, height }: Diagram) {
  await img.decode();
  const scale = Math.min(2, 4096 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas unavailable');
  context.fillStyle = '#000';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(img, 0, 0, canvas.width, canvas.height);
  const png = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve),
  );
  if (!png || !img.isConnected) throw new Error('Image unavailable');
  const link = document.createElement('a');
  const url = URL.createObjectURL(png);
  link.href = url;
  link.download = 'diagram.png';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function DiagramViewer({
  image,
  label,
}: {
  image: Diagram;
  label: string;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLImageElement>(null);
  const center = useRef([0.5, 0.5]);
  const [level, setLevel] = useState(0);
  const [failed, setFailed] = useState(false);
  const percent = zoomSteps[level] * 100;

  function zoom(next: number) {
    const area = viewport.current;
    if (!area) return;
    center.current = [
      (area.scrollLeft + area.clientWidth / 2) / area.scrollWidth,
      (area.scrollTop + area.clientHeight / 2) / area.scrollHeight,
    ];
    setLevel(next);
  }

  useLayoutEffect(() => {
    const area = viewport.current;
    if (!area || level === 0) return;
    area.scrollLeft =
      area.scrollWidth * center.current[0] - area.clientWidth / 2;
    area.scrollTop =
      area.scrollHeight * center.current[1] - area.clientHeight / 2;
  }, [level]);

  return (
    <Dialog
      onOpenChange={(open) => {
        if (open) {
          setLevel(0);
          setFailed(false);
        }
      }}
    >
      <DialogTrigger
        className="chat-expand-diagram"
        aria-label="Expand diagram"
        title="Expand diagram"
      />
      <DialogBackdrop className="diagram-backdrop" />
      <DialogContent
        className="diagram-viewer ph-dark"
        initialFocus=".diagram-viewport"
      >
        <header>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription className="sr-only">
            Zoom in for details. Use the arrow keys or scroll to move around.
          </DialogDescription>
          <Button
            type="button"
            onClick={async () => {
              if (!picture.current) return;
              setFailed(false);
              try {
                await savePng(picture.current, image);
              } catch {
                setFailed(true);
              }
            }}
          >
            <PhosphorIcon name="download" /> Save PNG
          </Button>
          <DialogClose aria-label="Close diagram">
            <PhosphorIcon name="close" />
          </DialogClose>
        </header>
        <div
          ref={viewport}
          className="diagram-viewport"
          tabIndex={0}
          aria-label="Diagram preview"
        >
          <img
            ref={picture}
            src={image.url}
            alt={label}
            width={image.width}
            height={image.height}
            draggable={false}
            style={{
              width: `min(${percent}cqw, ${(percent * image.width) / image.height}cqh)`,
            }}
          />
        </div>
        <footer>
          <Button
            type="button"
            aria-label="Zoom out"
            disabled={level === 0}
            onClick={() => zoom(level - 1)}
          >
            −
          </Button>
          <output aria-label="Diagram zoom">{percent}%</output>
          <Button
            type="button"
            aria-label="Zoom in"
            disabled={level === zoomSteps.length - 1}
            onClick={() => zoom(level + 1)}
          >
            +
          </Button>
          <Button
            type="button"
            aria-label="Fit diagram"
            disabled={level === 0}
            onClick={() => zoom(0)}
          >
            Fit
          </Button>
        </footer>
        {failed && (
          <p role="status">
            Couldn’t save the image. Try again or copy the source.
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
