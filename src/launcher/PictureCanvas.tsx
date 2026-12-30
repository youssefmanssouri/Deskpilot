import { useEffect, useRef } from 'react';

interface PictureCanvasProps {
  /** A picture file. It is drawn here instead of loaded from an address. */
  picture: Blob;
  /** Longest side in pixels; bigger pictures are made smaller. */
  maxSize: number;
  className?: string;
  onSize?: (width: number, height: number) => void;
}

export function PictureCanvas({ picture, maxSize, className, onSize }: PictureCanvasProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const sizeRef = useRef(onSize);
  sizeRef.current = onSize;
  useEffect(() => {
    if (typeof createImageBitmap !== 'function') return;
    let active = true;
    createImageBitmap(picture)
      .then((bitmap) => {
        const canvas = ref.current;
        if (active && canvas) {
          const scale = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height));
          canvas.width = Math.max(1, Math.round(bitmap.width * scale));
          canvas.height = Math.max(1, Math.round(bitmap.height * scale));
          const context = canvas.getContext('2d');
          if (context) {
            context.imageSmoothingQuality = 'high';
            context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
          }
          sizeRef.current?.(bitmap.width, bitmap.height);
        }
        bitmap.close();
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [picture, maxSize]);
  return <canvas ref={ref} className={className} />;
}
