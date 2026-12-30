import type { Config } from 'tailwindcss';
import colors from 'tailwindcss/colors';

// RGB channels preserve Tailwind's opacity modifiers in both themes.
const tone = (name: string) => `rgb(var(--${name}) / <alpha-value>)`;

export default {
  darkMode: 'selector',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        slate: {
          50: tone('canvas'),
          100: tone('subtle'),
          200: tone('divider'),
          300: tone('outline'),
          400: tone('muted'),
          500: tone('secondary'),
          600: tone('body'),
          700: tone('strong'),
          800: tone('heading'),
          900: tone('primary'),
        },
        brand: {
          ...colors.indigo,
          50: tone('accent-soft'),
          100: tone('accent-tint'),
          200: tone('accent-border'),
          300: tone('accent-ring'),
        },
      },
      // Filled buttons retain white labels, while white panels follow the theme.
      backgroundColor: { white: tone('surface') },
      textColor: {
        brand: {
          600: tone('accent-text'),
          700: tone('accent-strong'),
          800: tone('accent-strong'),
          900: tone('accent-strong'),
        },
      },
      fontFamily: {
        sans: [
          '-apple-system',
          'BlinkMacSystemFont',
          '"Segoe UI"',
          'Roboto',
          '"Helvetica Neue"',
          'Arial',
          'sans-serif',
        ],
        mono: [
          'ui-monospace',
          'SFMono-Regular',
          'Menlo',
          'Monaco',
          'Consolas',
          'monospace',
        ],
      },
    },
  },
  plugins: [],
} satisfies Config;
