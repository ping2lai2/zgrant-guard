import { createTheme } from '@mantine/core';
import type { MantineColorsTuple } from '@mantine/core';

/**
 * 10-shade Zcash yellow palette centered on #F4B728 (index 5).
 * Index 5 (#F4B728) is used for primary filled actions with dark ink (autoContrast),
 * while indices 7–9 provide WCAG AA contrast on light surfaces.
 */
const zcash: MantineColorsTuple = [
  '#fff8e1',
  '#ffefc0',
  '#fede86',
  '#fdcc4b',
  '#f9bf2e',
  '#f4b728',
  '#dba016',
  '#b7810c',
  '#8c5f04',
  '#6b4602',
];

/**
 * Deep slate-navy dark surface scale preserving crisp card separation
 * and >= 7:1 text contrast on dark surfaces.
 */
const dark: MantineColorsTuple = [
  '#f1f5f9', // 0: primary text on dark
  '#cbd5e1', // 1: secondary text
  '#9aa8be', // 2: dimmed / muted text (>= 5.8:1 on dark.7)
  '#64748b', // 3: subtle labels / icons
  '#374a6b', // 4: strong border
  '#243148', // 5: default border
  '#162033', // 6: elevated surface / inputs
  '#111827', // 7: card surface / body
  '#0d1320', // 8: subtle recessed surface
  '#090d16', // 9: deepest background
];

export const zggTheme = createTheme({
  primaryColor: 'zcash',
  primaryShade: { light: 5, dark: 5 },
  autoContrast: true,
  luminanceThreshold: 0.35,
  defaultRadius: 'md',
  fontFamily:
    "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
  fontFamilyMonospace:
    'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  headings: {
    fontFamily:
      "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
    fontWeight: '700',
  },
  colors: {
    zcash,
    dark,
  },
  components: {
    Button: {
      defaultProps: {
        radius: 'sm',
      },
    },
    ActionIcon: {
      defaultProps: {
        radius: 'sm',
      },
    },
    Card: {
      defaultProps: {
        radius: 'lg',
        withBorder: true,
      },
    },
    Paper: {
      defaultProps: {
        radius: 'md',
      },
    },
    Badge: {
      defaultProps: {
        radius: 'xl',
      },
    },
    Alert: {
      defaultProps: {
        radius: 'md',
      },
    },
    Modal: {
      defaultProps: {
        radius: 'lg',
        centered: true,
      },
    },
  },
});
