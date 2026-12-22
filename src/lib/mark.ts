// The site's mark, a squared spiral. The Open Graph image and the site icon draw it from here. The
// page's own `Mark.tsx` keeps a literal copy so the client bundle needs no import for it, and
// `tests/unit/site-icon.test.ts` holds the two equal.
export const MARK_VIEWBOX = "0 0 16 16";
export const MARK_PATH = "M2.5 13.5v-11h11v11H8V8";
// In the viewBox's units; `.mark` in `top-bar.css` sets the same value for the page.
export const MARK_STROKE = 1.8;
