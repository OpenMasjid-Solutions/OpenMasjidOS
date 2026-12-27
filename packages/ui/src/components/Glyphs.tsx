// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The brand mark (CLAUDE.md §14). No sacred text — geometric/architectural motifs only.
 *
 * MasjidMark is the official OpenMasjid logo icon (the actual artwork, cropped
 * from the brand PNG to a transparent silhouette). It is rendered as a CSS mask
 * filled with `currentColor`, so it shows the real mark AND adapts to the theme
 * (dark/light) at any size — exactly the behaviour the old inline glyph had.
 */
import markUrl from '../assets/logo-mark.png';

interface GlyphProps {
  size?: number;
  className?: string;
}

/** The OpenMasjid crescent-and-dome logo icon (real artwork, theme-adaptive). */
export function MasjidMark({ size = 28, className }: GlyphProps) {
  const mask = `url(${markUrl}) center / contain no-repeat`;
  return (
    <span
      className={className}
      aria-hidden="true"
      style={{
        display: 'inline-block',
        width: size,
        height: size,
        backgroundColor: 'currentColor',
        WebkitMask: mask,
        mask,
      }}
    />
  );
}
