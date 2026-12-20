/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */
import { type ThemeConfig, extendTheme } from '@chakra-ui/react'
import type { StyleFunctionProps } from '@chakra-ui/react'

const config: ThemeConfig = {
  initialColorMode: 'dark',
  useSystemColorMode: false,
}

const theme = extendTheme({
  config,
  fonts: {
    heading:
      '"Inter", "Noto Sans TC", "Noto Sans JP", "Noto Sans", system-ui, -apple-system, sans-serif',
    body: '"Inter", "Noto Sans TC", "Noto Sans JP", "Noto Sans", system-ui, -apple-system, sans-serif',
  },
  colors: {
    nyxia: {
      bg: '#0d0d14',
      sidebar: 'rgba(14, 14, 22, 0.92)',
      surface: 'rgba(18, 18, 28, 0.82)',
      surfaceHover: 'rgba(26, 26, 40, 0.9)',
      border: 'rgba(255, 255, 255, 0.08)',
      borderStrong: 'rgba(255, 255, 255, 0.14)',
      accent: '#f08a74',
      accentSecondary: '#ff9f43',
      teal: '#4ecdc4',
      text: '#f4f4f5',
      textSecondary: '#a1a1aa',
      textMuted: '#71717a',
    },
    brand: {
      green: 'rgb(0, 186, 124)',
      red: '#DD277E',
      blue: '#414CE0',
      yellow: {
        50: '#F1BA1D',
        100: '#F1BA1D',
        200: '#F1BA1D',
        300: '#d8a40d',
        400: '#d8a40d',
        500: '#d8a40d',
        600: '#d8a40d',
        700: '#d8a40d',
        800: '#d8a40d',
        900: '#d8a40d',
      },
      pink: {
        50: '#d6438e',
        100: '#d6438e',
        200: '#d6438e',
        300: '#bc2975',
        400: '#bc2975',
        500: '#bc2975',
        600: '#bc2975',
        700: '#bc2975',
        800: '#bc2975',
        900: '#bc2975',
      },
      bg: '#0d0d14',
    },
    token: {
      default: 'white',
      active: '#4ecdc4',
    },
  },
  components: {
    Button: {
      baseStyle: {
        borderRadius: 'lg',
        fontWeight: '500',
        transitionProperty: 'background-color, border-color, color, box-shadow',
        transitionDuration: '200ms',
      },
    },
    Switch: {
      baseStyle: {
        track: {
          bg: 'rgba(255, 255, 255, 0.14)',
          _checked: {
            bg: '#f08a74',
          },
        },
        thumb: {
          bg: 'white',
        },
      },
    },
    Input: {
      variants: {
        outline: {
          field: {
            bg: 'rgba(18, 18, 28, 0.82)',
            borderColor: 'rgba(255, 255, 255, 0.1)',
            borderRadius: 'lg',
            _hover: {
              borderColor: 'rgba(255, 255, 255, 0.2)',
            },
            _focusVisible: {
              borderColor: '#f08a74',
              boxShadow: '0 0 0 1px #f08a74',
            },
          },
        },
      },
    },
    Select: {
      variants: {
        outline: {
          field: {
            bg: 'rgba(18, 18, 28, 0.82)',
            borderColor: 'rgba(255, 255, 255, 0.1)',
            borderRadius: 'lg',
            _hover: {
              borderColor: 'rgba(255, 255, 255, 0.2)',
            },
            _focusVisible: {
              borderColor: '#f08a74',
              boxShadow: '0 0 0 1px #f08a74',
            },
          },
        },
      },
    },
    Table: {
      variants: {
        simple: {
          th: {
            borderColor: 'rgba(255, 255, 255, 0.08)',
            color: '#a1a1aa',
          },
          td: {
            borderColor: 'rgba(255, 255, 255, 0.06)',
          },
        },
      },
    },
    Kbd: {
      baseStyle: {
        bg: 'rgba(255, 255, 255, 0.08)',
        borderColor: 'rgba(255, 255, 255, 0.16)',
        color: '#f4f4f5',
        borderRadius: 'md',
        px: 1.5,
      },
    },
  },
  styles: {
    global: (props: StyleFunctionProps) => ({
      html: {
        height: '100%',
      },
      body: {
        bg: props.colorMode === 'dark' ? '#0d0d14' : 'inherit',
        bgImage:
          props.colorMode === 'dark'
            ? 'radial-gradient(circle at 0% 0%, rgba(240, 138, 116, 0.09) 0%, transparent 45%), radial-gradient(circle at 100% 100%, rgba(78, 205, 196, 0.07) 0%, transparent 45%)'
            : undefined,
        bgAttachment: props.colorMode === 'dark' ? 'fixed' : undefined,
        color: props.colorMode === 'dark' ? '#f4f4f5' : 'inherit',
        height: '100%',
        overflowY: 'auto',
        fontFamily: 'body',
      },
      '#root': {
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
      },
    }),
  },
})

export default theme
