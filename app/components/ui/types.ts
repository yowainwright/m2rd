import type { ReactNode } from 'react';

export interface ScrollViewProps {
  width: number;
  height: number;
  contentWidth: number;
  contentHeight: number;
  scrollLeft: number;
  scrollTop: number;
  children: ReactNode;
  'aria-label'?: string;
}

export interface ScrollbarProps {
  length: number;
  contentLength: number;
  offset: number;
  vertical?: boolean;
}

export type BorderStyle =
  | 'single'
  | 'double'
  | 'round'
  | 'bold'
  | 'singleDouble'
  | 'doubleSingle'
  | 'classic';

export interface ColorTokens {
  primary: string;
  mutedForeground: string;
  border: string;
}

export interface BorderTokens {
  style: BorderStyle;
}

export interface Theme {
  colors: ColorTokens;
  border: BorderTokens;
}

export interface UnicodeContextValue {
  unicode: boolean;
}

export interface ThemeContextValue {
  setTheme: (theme: Theme) => void;
  theme: Theme;
}
