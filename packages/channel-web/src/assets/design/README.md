# AX design assets

Exported from the supplied [AX Figma file](https://www.figma.com/design/yDka46zOpwgipUxTBWiXuo/?node-id=24-20), light frame `24:36` and dark frame `31:9`, on October 8, 2026. The shape is the export, untouched. The colour is ours: the design system's accent, light and dark, and a test in `components/__tests__/AxDesignMark.test.tsx` keeps the two in step.

- `ax-mark-light.svg`, `ax-mark-dark.svg`: 27px sidebar/header mark (shown at the package `Image` `md` size, 26px).

`AxDesignMark` selects the resolved theme variant. All artwork is decorative; accessible names belong to the surrounding product controls and text. Operator branding continues to override the default brand mark.

Libre Franklin is self-hosted under `public/fonts`, with its OFL license. Theme tokens and component usage are documented in `packages/ui/DESIGN.md`.
