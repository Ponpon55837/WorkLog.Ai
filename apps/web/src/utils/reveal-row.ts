/** Scrolls until the whole row is seen. What takes the focus in it is its title alone, a line of several. */
export function revealRow(inside: Element | null | undefined): void {
  (inside?.closest(".ui-box-row") ?? inside)?.scrollIntoView({ block: "nearest" });
}
