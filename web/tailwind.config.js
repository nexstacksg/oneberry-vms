/**
 * Tailwind reads the design tokens in css/tokens.css; it defines no values
 * of its own. Use the semantic names (bg-card, text-muted-foreground,
 * text-success, bg-data-person, text-label …) rather than Tailwind's raw
 * palette (gray-500, red-600), so both themes stay correct.
 *
 * Dark mode is the `dark:` variant declared in css/base.css
 * (<html data-theme="dark">).
 *
 * @type {import('tailwindcss').Config}
 */
// Tailwind v4 applies opacity modifiers (bg-card/50) with color-mix().
const channel = (name) => `hsl(var(--${name}))`;
const pair = (name) => ({
  DEFAULT: channel(name),
  foreground: channel(`${name}-foreground`),
});
const status = (name) => ({
  DEFAULT: channel(name),
  foreground: channel(`${name}-foreground`),
  muted: channel(`${name}-muted`),
  'muted-foreground': channel(`${name}-muted-foreground`),
});

export default {
  content: [
    './index.html',
    './*.html',
    './js/**/*.js',
    './js/**/*.jsx',
    './js/**/*.ts',
    './js/**/*.tsx',
    './css/**/*.css',
  ],
  theme: {
    extend: {
      spacing: {
        '4.5': '1.125rem',
        control: 'var(--control-md)',
        'control-sm': 'var(--control-sm)',
        'control-lg': 'var(--control-lg)',
      },
      minWidth: {
        '8': '2rem',
      },
      colors: {
        border: channel('border-color'),
        input: channel('input'),
        ring: channel('ring'),
        background: channel('background'),
        foreground: channel('foreground'),
        primary: pair('primary'),
        secondary: pair('secondary'),
        muted: pair('muted'),
        subtle: { foreground: channel('subtle-foreground') },
        accent: pair('accent'),
        popover: pair('popover'),
        card: pair('card'),
        destructive: pair('danger'),
        success: status('success'),
        warning: status('warning'),
        danger: status('danger'),
        info: status('info'),
        data: {
          person: pair('data-person'),
          vehicle: pair('data-vehicle'),
          motion: pair('data-motion'),
        },
        overlay: {
          DEFAULT: channel('overlay'),
          foreground: channel('on-overlay'),
        },
      },
      fontFamily: {
        sans: ['var(--font-sans)'],
        mono: ['var(--font-mono)'],
      },
      fontSize: {
        // Tailwind's size names, resized to the token scale
        xs: ['var(--text-caption)', { lineHeight: 'var(--text-caption-lh)' }],
        sm: ['var(--text-label)', { lineHeight: 'var(--text-label-lh)' }],
        base: ['var(--text-body)', { lineHeight: 'var(--text-body-lh)' }],
        lg: ['var(--text-heading)', { lineHeight: 'var(--text-heading-lh)' }],
        xl: ['1.125rem', { lineHeight: '1.625rem' }],
        '2xl': ['var(--text-title)', { lineHeight: 'var(--text-title-lh)', letterSpacing: 'var(--tracking-tight)' }],
        '3xl': ['var(--text-display)', { lineHeight: 'var(--text-display-lh)', letterSpacing: 'var(--tracking-tight)' }],
        // Role names: prefer these in new code
        micro: ['var(--text-micro)', { lineHeight: 'var(--text-micro-lh)' }],
        caption: ['var(--text-caption)', { lineHeight: 'var(--text-caption-lh)' }],
        label: ['var(--text-label)', { lineHeight: 'var(--text-label-lh)' }],
        body: ['var(--text-body)', { lineHeight: 'var(--text-body-lh)' }],
        heading: ['var(--text-heading)', { lineHeight: 'var(--text-heading-lh)', letterSpacing: 'var(--tracking-snug)', fontWeight: '600' }],
        title: ['var(--text-title)', { lineHeight: 'var(--text-title-lh)', letterSpacing: 'var(--tracking-tight)', fontWeight: '600' }],
        display: ['var(--text-display)', { lineHeight: 'var(--text-display-lh)', letterSpacing: 'var(--tracking-tight)', fontWeight: '600' }],
      },
      borderRadius: {
        sm: 'var(--radius-sm)',
        DEFAULT: 'var(--radius)',
        md: 'var(--radius)',
        lg: 'var(--radius-lg)',
        xl: 'var(--radius-xl)',
        '2xl': 'var(--radius-xl)',
        pill: 'var(--radius-pill)',
      },
      boxShadow: {
        sm: 'var(--shadow-sm)',
        DEFAULT: 'var(--shadow-sm)',
        md: 'var(--shadow-md)',
        lg: 'var(--shadow-lg)',
        xl: 'var(--shadow-lg)',
      },
      transitionDuration: {
        fast: 'var(--duration-fast)',
        DEFAULT: 'var(--duration-base)',
      },
    },
  },
  plugins: [],
}
