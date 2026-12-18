import { palette } from './palette.ts';
import React from 'react';
import styled, { createGlobalStyle, ThemeProvider } from 'styled-components';
import type { TenantBranding } from '../types/index.ts';
import { DEFAULT_BRANDING } from '../types/index.ts';

export function computeContrastForeground(hex: string): string {
  const clean = hex.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return palette.ivory;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const luminance = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return luminance > 0.42 ? palette.ink : palette.ivory;
}

interface BrandGlobalProps {
  $primary: string;
  $primaryFg: string;
  $secondary: string;
  $accent: string;
  $sidebar: string;
  $sidebarFg: string;
}

const BrandVariables = createGlobalStyle<BrandGlobalProps>`
  :root {
    --brand-primary: ${(p) => p.$primary};
    --brand-primary-fg: ${(p) => p.$primaryFg};
    --brand-secondary: ${(p) => p.$secondary};
    --brand-accent: ${(p) => p.$accent};
    --brand-sidebar: ${(p) => p.$sidebar};
    --brand-sidebar-fg: ${(p) => p.$sidebarFg};
  }
`;

export const BrandPrimaryButton = styled.button<{ $bg?: string; $fg?: string }>`
  background-color: ${(p) => p.$bg || 'var(--brand-primary)'};
  color: ${(p) => p.$fg || (p.$bg ? computeContrastForeground(p.$bg) : 'var(--brand-primary-fg)')};
  transition: opacity 150ms cubic-bezier(0.16, 1, 0.3, 1), transform 120ms ease;
  &:hover:not(:disabled) {
    opacity: 0.92;
  }
  &:active:not(:disabled) {
    transform: translateY(0.5px);
  }
  &:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
`;

export const BrandProgressFill = styled.div<{ $percent: number; $color?: string }>`
  width: ${(p) => Math.max(0, Math.min(100, p.$percent))}%;
  background-color: ${(p) => p.$color || 'var(--brand-primary)'};
  transition: width 260ms cubic-bezier(0.16, 1, 0.3, 1);
`;

export const BrandSwatch = styled.span<{ $color: string }>`
  background-color: ${(p) => p.$color};
`;

export const BrandSidebarSurface = styled.aside<{ $bg?: string }>`
  background-color: ${(p) => p.$bg || 'var(--brand-sidebar)'};
`;

export const BrandThemeProvider: React.FC<{ branding: TenantBranding | null; children: React.ReactNode }> = ({
  branding,
  children,
}) => {
  // Keep presentation defaults separate from persisted company settings.
  const active = branding ?? {
    ...DEFAULT_BRANDING,
    primaryColor: palette.champagne,
    secondaryColor: palette.muted,
    accentColor: palette.champagne,
    sidebarColor: palette.panel,
  };
  const primary = /^#[0-9a-fA-F]{6}$/.test(active.primaryColor) ? active.primaryColor : DEFAULT_BRANDING.primaryColor;
  const secondary = /^#[0-9a-fA-F]{6}$/.test(active.secondaryColor) ? active.secondaryColor : DEFAULT_BRANDING.secondaryColor;
  const accent = /^#[0-9a-fA-F]{6}$/.test(active.accentColor) ? active.accentColor : DEFAULT_BRANDING.accentColor;
  const sidebar = /^#[0-9a-fA-F]{6}$/.test(active.sidebarColor) ? active.sidebarColor : DEFAULT_BRANDING.sidebarColor;
  const primaryFg = computeContrastForeground(primary);
  const sidebarFg = computeContrastForeground(sidebar);

  return (
    <ThemeProvider theme={{ ...active, primaryColor: primary, secondaryColor: secondary, accentColor: accent, sidebarColor: sidebar, primaryFg, sidebarFg }}>
      <BrandVariables
        $primary={primary}
        $primaryFg={primaryFg}
        $secondary={secondary}
        $accent={accent}
        $sidebar={sidebar}
        $sidebarFg={sidebarFg}
      />
      {children}
    </ThemeProvider>
  );
};
