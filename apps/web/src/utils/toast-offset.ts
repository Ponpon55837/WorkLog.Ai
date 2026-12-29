interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface ToastObstacle extends Box {
  /** How much worse covering this is than covering as much of something that can be scrolled away. */
  weight: number;
}

interface ToastOffsetInput {
  obstacles: readonly ToastObstacle[];
  host: { left: number; right: number; height: number };
  viewportHeight: number;
  baseOffset: number;
  gap: number;
}

function overlap(start: number, end: number, otherStart: number, otherEnd: number): number {
  return Math.max(0, Math.min(end, otherEnd) - Math.max(start, otherStart));
}

/**
 * The offset between `baseOffset` and the top of the view that covers the least, and the lowest of those that do:
 * argmin over c of Σ weight × area(toasts at c ∩ obstacle). That sum is linear between the edges of the obstacles, so
 * only the places just above and just below one, and both ends, need a look.
 */
export function toastBottomOffset({ obstacles, host, viewportHeight, baseOffset, gap }: ToastOffsetInput): number {
  const highest = viewportHeight - host.height - gap;
  const covered = (offset: number) => {
    const bottom = viewportHeight - offset;
    return obstacles.reduce(
      (sum, box) =>
        sum +
        box.weight *
          overlap(host.left, host.right, box.left, box.right) *
          overlap(bottom - host.height, bottom, box.top, box.bottom),
      0,
    );
  };
  return obstacles
    .flatMap((box) => [viewportHeight - box.top + gap, viewportHeight - box.bottom - gap - host.height])
    .concat(highest)
    .filter((offset) => offset > baseOffset && offset <= highest)
    .sort((left, right) => left - right)
    .reduce((best, offset) => (covered(offset) < covered(best) ? offset : best), baseOffset);
}
