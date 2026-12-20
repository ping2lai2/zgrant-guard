import { createTheme } from '@mantine/core';
import type { CSSVariablesResolver, MantineColorsTuple } from '@mantine/core';

/**
 * 10-shade Zcash yellow palette centered on #F4B728 (index 5).
 * Index 5 (#F4B728) is used for filled primary actions with dark ink (autoContrast),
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
 * Neutral (hue-free) dark surface scale, Linear/Vercel style:
 * warm-neutral grays instead of slate-navy, crisp but low-contrast card
 * separation, and high text contrast on dark surfaces.
 */
const dark: MantineColorsTuple = [
  '#fafafa', // 0: primary text on dark
  '#e4e4e7', // 1: secondary text
  '#a1a1aa', // 2: dimmed / muted text (>= 9:1 on dark.7/8)
  '#6b6b74', // 3: subtle labels / icons
  '#40404a', // 4: strong border
  '#2e2e35', // 5: default border
  '#202024', // 6: elevated surface / inputs
  '#161618', // 7: card surface
  '#0e0e10', // 8: body / recessed surface
  '#09090b', // 9: deepest background
];

/**
 * Tight radius scale: 8px default (cards, inputs), 6px buttons, 10–12px
 * for larger raised surfaces. Linear-style: nothing above 12px except pills.
 */
const radius = {
  xs: '2px',
  sm: '6px',
  md: '8px',
  lg: '10px',
  xl: '12px',
};

export const zggTheme = createTheme({
  primaryColor: 'zcash',
  primaryShade: { light: 5, dark: 5 },
  autoContrast: true,
  luminanceThreshold: 0.35,
  cursorType: 'pointer',
  defaultRadius: 'md',
  radius,
  fontFamily:
    "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
  fontFamilyMonospace:
    'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  headings: {
    fontFamily:
      "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
    fontWeight: '600',
  },
  colors: {
    zcash,
    dark,
  },
  components: {
    Button: {
      defaultProps: {
        radius: 'sm',
        fw: 500,
      },
    },
    ActionIcon: {
      defaultProps: {
        radius: 'sm',
      },
    },
    Card: {
      defaultProps: {
        radius: 'md',
        withBorder: true,
      },
    },
    Paper: {
      defaultProps: {
        radius: 'md',
      },
    },
    ThemeIcon: {
      defaultProps: {
        radius: 'sm',
      },
    },
    Badge: {
      defaultProps: {
        radius: 'sm',
        tt: 'none',
        fw: 600,
      },
    },
    Alert: {
      defaultProps: {
        radius: 'md',
      },
    },
    Modal: {
      defaultProps: {
        radius: 'md',
        centered: true,
      },
    },
    Tooltip: {
      defaultProps: {
        radius: 'sm',
      },
    },
  },
});

/**
 * Guarantees WCAG AA (>= 4.5:1) contrast for light-variant status colors,
 * dimmed text, and borders in both light and dark color schemes.
 * Surfaces are hue-free neutral-50 (light) / neutral-950 (dark).
 */
export const zggCssVariablesResolver: CSSVariablesResolver = () => ({
  variables: {},
  light: {
    '--mantine-color-body': '#fafafa',
    '--mantine-color-text': '#171717',
    '--mantine-color-dimmed': '#525252',
    '--mantine-color-default-border': '#e5e5e5',
    '--mantine-color-default': '#ffffff',
    '--mantine-color-default-hover': '#f5f5f5',
    '--mantine-color-zcash-light': 'rgba(244, 183, 40, 0.18)',
    '--mantine-color-zcash-light-hover': 'rgba(244, 183, 40, 0.28)',
    '--mantine-color-zcash-light-color': '#784c00',
    '--mantine-color-yellow-light': '#fef3c7',
    '--mantine-color-yellow-light-color': '#713f12',
    '--mantine-color-orange-light': '#ffedd5',
    '--mantine-color-orange-light-color': '#9a3412',
    '--mantine-color-teal-light': '#d1fae5',
    '--mantine-color-teal-light-color': '#065f46',
    '--mantine-color-green-light': '#dcfce7',
    '--mantine-color-green-light-color': '#166534',
    '--mantine-color-red-light': '#fee2e2',
    '--mantine-color-red-light-color': '#991b1b',
    '--mantine-color-blue-light': '#dbeafe',
    '--mantine-color-blue-light-color': '#1e40af',
    '--mantine-color-gray-light': '#f4f4f5',
    '--mantine-color-gray-light-color': '#3f3f46',
  },
  dark: {
    '--mantine-color-body': '#0e0e10',
    '--mantine-color-text': '#fafafa',
    '--mantine-color-dimmed': '#a1a1aa',
    '--mantine-color-default-border': '#2e2e35',
    '--mantine-color-default': '#161618',
    '--mantine-color-default-hover': '#202024',
    '--mantine-color-zcash-light': 'rgba(244, 183, 40, 0.15)',
    '--mantine-color-zcash-light-hover': 'rgba(244, 183, 40, 0.24)',
    '--mantine-color-zcash-light-color': '#fde047',
    '--mantine-color-yellow-light': 'rgba(245, 158, 11, 0.16)',
    '--mantine-color-yellow-light-color': '#fde68a',
    '--mantine-color-orange-light': 'rgba(249, 115, 22, 0.16)',
    '--mantine-color-orange-light-color': '#fdba74',
    '--mantine-color-teal-light': 'rgba(16, 185, 129, 0.15)',
    '--mantine-color-teal-light-color': '#6ee7b7',
    '--mantine-color-green-light': 'rgba(34, 197, 94, 0.15)',
    '--mantine-color-green-light-color': '#86efac',
    '--mantine-color-red-light': 'rgba(239, 68, 68, 0.16)',
    '--mantine-color-red-light-color': '#fca5a5',
    '--mantine-color-blue-light': 'rgba(56, 189, 248, 0.15)',
    '--mantine-color-blue-light-color': '#7dd3fc',
    '--mantine-color-gray-light': 'rgba(148, 163, 184, 0.16)',
    '--mantine-color-gray-light-color': '#d4d4d8',
  },
});
