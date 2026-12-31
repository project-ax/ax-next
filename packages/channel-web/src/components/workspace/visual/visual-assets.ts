// Everything the chat-visuals frame needs that isn't the model's own HTML.
//
// The frame is a `sandbox="allow-scripts"` srcdoc with `default-src 'none'`,
// so it can't fetch a thing: the libraries ride in as source text and the font
// as data URLs. The library strings are only ever inlined into that frame —
// nothing here is executed in the app realm. This module is heavy (~230 KB of
// library text) and is meant to be lazy-loaded, never imported from the main
// entry.
//
// Pins (exact, in package.json devDependencies): chart.js 4.5.1,
// html-to-image 1.11.13. `ax-vendor/*` is resolved by `vendor-aliases.ts`.
//
// The font is the app's own Latin file (public/fonts, Libre Franklin from
// @fontsource-variable/libre-franklin 6.0.2, OFL-1.1), one variable face for
// every weight. It's copied here, byte for byte, so the build can inline it.
import chartSource from 'ax-vendor/chart.umd.min.js?raw';
import htmlToImageSource from 'ax-vendor/html-to-image.js?raw';
import libreFranklin from './fonts/libre-franklin-latin.woff2?inline';
import { FRAME_RUNTIME_SOURCE } from './frame-runtime-source';
import type { VisualAssets } from './visual-doc';

/** Library sources in load order: chart.js UMD, then html-to-image UMD. */
export const VISUAL_LIBRARY_SOURCES: readonly string[] = Object.freeze([
  chartSource,
  htmlToImageSource,
]);

export const LIBRE_FRANKLIN_FONT_URL: string = libreFranklin;

export function fontFaceCss(url: string): string {
  return `@font-face{font-family:'Libre Franklin';font-style:normal;font-weight:100 900;font-display:block;src:url(${url}) format('woff2')}`;
}

export const VISUAL_FONT_FACE_CSS: string = fontFaceCss(LIBRE_FRANKLIN_FONT_URL);

export const DEFAULT_VISUAL_ASSETS: VisualAssets = Object.freeze({
  fontFaceCss: VISUAL_FONT_FACE_CSS,
  librarySources: VISUAL_LIBRARY_SOURCES,
  runtimeSource: FRAME_RUNTIME_SOURCE,
});
