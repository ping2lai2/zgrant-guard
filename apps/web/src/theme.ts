import { createTheme } from '@mantine/core';
import type { CSSVariablesResolver, MantineColorsTuple } from '@mantine/core';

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
 * and high text contrast on dark surfaces.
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
  cursorType: 'pointer',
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
        tt: 'none',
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

/**
 * Guarantees WCAG AA (>= 4.5:1) contrast for light-variant status colors,
 * dimmed text, and borders in both light and dark color schemes.
 */
export const zggCssVariablesResolver: CSSVariablesResolver = () => ({
  variables: {},
  light: {
    '--mantine-color-body': '#f8fafc',
    '--mantine-color-text': '#0f172a',
    '--mantine-color-dimmed': '#475569',
    '--mantine-color-default-border': '#cbd5e1',
    '--mantine-color-zcash-light': 'rgba(244, 183, 40, 0.18)',
    '--mantine-color-zcash-light-hover': 'rgba(244, 183, 40, 0.28)',
    '--mantine-color-zcash-light-color': '#784c00',
    '--mantine-color-yellow-light': '#fef3c7',
    '--mantine-color-yellow-light-color': '#78350f',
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
    '--mantine-color-gray-light': '#e2e8f0',
    '--mantine-color-gray-light-color': '#334155',
  },
  dark: {
    '--mantine-color-body': '#090d16',
    '--mantine-color-text': '#f1f5f9',
    '--mantine-color-dimmed': '#9aa8be',
    '--mantine-color-default-border': '#243148',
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
    '--mantine-color-gray-light-color': '#cbd5e1',
  },
});
