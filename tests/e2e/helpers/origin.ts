// The origin `pnpm test:e2e` builds with. The script's `${NEXT_PUBLIC_SITE_ORIGIN:-...}` treats an
// empty value as unset, so this must do the same.
export const DEFAULT_E2E_ORIGIN = "http://127.0.0.1:3100";

export function e2eOrigin(value: string | undefined): string {
  return value === undefined || value === "" ? DEFAULT_E2E_ORIGIN : value;
}
