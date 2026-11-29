interface PanelFillMetrics {
  mainBottom: number;
  bottomInset: number;
  listTop: number;
  trailingHeight: number;
  footerHeight: number;
  borderBottom: number;
}

export function panelFillHeight(metrics: PanelFillMetrics): number {
  const { mainBottom, bottomInset, listTop, trailingHeight, footerHeight, borderBottom } = metrics;
  return Math.floor(mainBottom - bottomInset - listTop - trailingHeight - footerHeight - borderBottom);
}
