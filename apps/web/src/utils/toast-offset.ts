interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface ToastOffsetInput {
  obstacles: Box[];
  host: { left: number; right: number; height: number };
  viewportHeight: number;
  baseOffset: number;
  gap: number;
}

export function toastBottomOffset({ obstacles, host, viewportHeight, baseOffset, gap }: ToastOffsetInput): number {
  const hostBottom = viewportHeight - baseOffset;
  const hostTop = hostBottom - host.height;
  return obstacles.reduce((offset, box) => {
    const overlapsHorizontally = box.left < host.right && box.right > host.left;
    const overlapsVertically = box.top < hostBottom && box.bottom > hostTop;
    return overlapsHorizontally && overlapsVertically ? Math.max(offset, viewportHeight - box.top + gap) : offset;
  }, baseOffset);
}
