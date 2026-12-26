export interface ShippedPackage {
  name: string;
  version: string;
  license: string;
  text: string;
}
export function packageDirectoryOf(file: string): string | undefined;
export function collectPackages(
  inputsByPart: Record<string, string[]>,
  describe?: (directory: string) => ShippedPackage,
): (ShippedPackage & { shippedIn: string[] })[];
export function renderNotices(packages: (ShippedPackage & { shippedIn: string[] })[]): string;
