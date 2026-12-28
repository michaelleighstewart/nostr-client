/** @type {import('tailwindcss').Config} */
module.exports = {
    content: [
      "src/features/**/*.{html,js,ts,tsx,jsx}",
      "src/pages/**/*.{html,js,ts,tsx,jsx}",
      "src/components/**/*.{html,js,ts,tsx,jsx}",
      "src/layouts/**/*.{html,js,ts,tsx,jsx}",
      "src/index.html",
      "src/App.tsx",
      "src/main.tsx"
    ],
    theme: {
      extend: {
        colors: {
          // Tailwind's own is too faint to read on these backgrounds
          gray: { 500: '#949cab' },
          'bg-primary': 'var(--color-bg-primary)',
          'bg-secondary': 'var(--color-bg-secondary)',
          'bg-card': 'var(--color-bg-card)',
          'bg-input': 'var(--color-bg-input)',
          'bg-hover': 'var(--color-bg-hover)',
          'accent': 'var(--color-accent)',
          'accent-hover': 'var(--color-accent-hover)',
        },
        screens: {
          'sm': '640px',
          'md': '768px',
          'lg': '1024px',
          'xl': '1280px',
        },
        boxShadow: {
          xs: "0px 1px 2px rgba(16, 24, 40, 0.05)",
          sm: "0px 1px 3px rgba(16, 24, 40, 0.1), 0px 1px 2px rgba(16, 24, 40, 0.06)",
          DEFAULT:
            "0px 4px 8px -2px rgba(16, 24, 40, 0.1), 0px 2px 4px -2px rgba(16, 24, 40, 0.06)",
          md: "0px 4px 8px -2px rgba(16, 24, 40, 0.1), 0px 2px 4px -2px rgba(16, 24, 40, 0.06)",
          lg: "0px 12px 16px -4px rgba(16, 24, 40, 0.1), 0px 4px 6px -2px rgba(16, 24, 40, 0.05)",
          xl: "0px 20px 24px -4px rgba(16, 24, 40, 0.1), 0px 8px 8px -4px rgba(16, 24, 40, 0.04)",
          "2xl": "0px 24px 48px -12px rgba(16, 24, 40, 0.25)",
          "3xl": "0px 32px 64px -12px rgba(16, 24, 40, 0.2)",
          "glow": "0 0 20px rgba(124, 58, 237, 0.15)",
          inner: "inset 0 2px 4px 0 rgba(0, 0, 0, 0.06)",
          none: "none",
        },
        fontSize: {
          h1: ["36px", "50px"],
          h2: ["32px", "44px"],
          h3: ["28px", "40px"],
          h4: ["22px", "31px"],
          h5: ["19px", "26px"],
          body1: ["24px", "30px"],
          body2: ["20px", "28px"],
          body3: ["18px", "25px"],
          body4: ["16px", "22px"],
          body5: ["14px", "19px"],
          body6: ["12px", "18px"],
        },
        fontFamily: {
          sans: ["Inter", "sans-serif"],
        },
        fontWeight: {
          light: 400,
          regular: 500,
          bold: 600,
          bolder: 700,
        },
        borderRadius: {
          0: "0",
          4: "4px",
          8: "8px",
          10: "10px",
          12: "12px",
          DEFAULT: "12px",
          16: "16px",
          20: "20px",
          24: "24px",
          48: "48px",
          full: "9999px",
        },
        lineHeight: {
          inherit: "inherit",
          0: "0",
        },
        animation: {
          'pulse-slow': 'pulse 3s cubic-bezier(0.4, 0, 0.6, 1) infinite',
          'shimmer': 'shimmer 2s linear infinite',
          'fade-in': 'fade-in 400ms ease-out',
        },
        keyframes: {
          'fade-in': { from: { opacity: '0' }, to: { opacity: '1' } },
          shimmer: {
            '0%': { backgroundPosition: '-200% 0' },
            '100%': { backgroundPosition: '200% 0' },
          },
        },
      },
    },
    plugins: [],
  };
