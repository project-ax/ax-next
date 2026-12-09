import type { Meta, StoryObj } from '@storybook/react-vite';
import { Inline } from '../layout/Inline.js';
import { Stack } from '../layout/Stack.js';
import { Image } from './Image.js';
import { Text } from './Text.js';

const meta = {
  title: 'Components/Image',
} satisfies Meta;

export default meta;
type Story = StoryObj;

// What a caller hands Image: an address it chose. These are inline SVG data: addresses, so the stories need no assets.
const svg = (body: string, width: number, height: number): string =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`,
  )}`;

// A square mark: a rounded tile with a ring in it.
const MARK = svg(
  '<rect width="64" height="64" rx="14" fill="#2f5d50"/><circle cx="32" cy="32" r="14" fill="none" stroke="#f3efe4" stroke-width="6"/>',
  64,
  64,
);
// A dark wordmark, twice as wide as it is tall: the kind of logo that disappears on a dark page.
const WORDMARK = svg(
  '<rect width="160" height="80" fill="none"/><text x="80" y="52" font-family="sans-serif" font-size="40" font-weight="700" text-anchor="middle" fill="#1b1b1b">Canopy</text>',
  160,
  80,
);
// A wide picture, bigger than most containers.
const BANNER = svg(
  '<rect width="1200" height="300" fill="#e7d9b8"/><circle cx="240" cy="150" r="90" fill="#2f5d50"/><rect x="420" y="90" width="620" height="120" rx="24" fill="#8a6f3b"/>',
  1200,
  300,
);

export const Sizes: Story = {
  render: () => (
    <Inline gap="md" align="center">
      <Image src={MARK} alt="" size="sm" />
      <Image src={MARK} alt="" size="md" />
      <Image src={MARK} alt="" size="lg" />
    </Inline>
  ),
};

export const WideLogo: Story = {
  render: () => (
    <Stack gap="sm" align="start">
      <Text>A wide image has a fixed height and its natural width.</Text>
      <Inline gap="md" align="center">
        <Image src={WORDMARK} alt="Canopy" size="sm" shape="wide" />
        <Image src={WORDMARK} alt="Canopy" size="md" shape="wide" />
      </Inline>
    </Stack>
  ),
};

// `invert` is for a dark logo on a dark theme. Switch the theme in the toolbar: on dark, the left one is nearly invisible.
export const InvertedOnDark: Story = {
  render: () => (
    <Stack gap="sm" align="start">
      <Text>Left: as is. Right: inverted. On the dark theme only the right one reads.</Text>
      <Inline gap="lg" align="center">
        <Image src={WORDMARK} alt="Canopy" size="md" shape="wide" />
        <Image src={WORDMARK} alt="Canopy" size="md" shape="wide" invert />
      </Inline>
    </Stack>
  ),
};

export const Framed: Story = {
  render: () => <Image src={MARK} alt="The new picture" size="lg" framed />,
};

// Its natural size, held to its container's width: this one is 1200px wide and shrinks to fit, keeping its proportions.
export const Fit: Story = {
  render: () => (
    <Stack gap="sm" align="center">
      <Image src={BANNER} alt="A banner" size="fit" />
      <Image src={MARK} alt="A small mark" size="fit" />
    </Stack>
  ),
};
