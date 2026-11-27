import React from 'react';
import type { UnitCode } from '../types';
import { resolveAssetSrc } from '../utils/assetUrl';

export const LOGO_YAYASAN_SRC = '/assets/aistudio/LOGO_YAYASAN_62d48ace.png';
export const LOGO_SMKS_SRC = '/assets/aistudio/LOGO_SMKS_9381e9c1.png';
export const LOGO_TUTWURI_SRC = '/assets/aistudio/tutwuri_handayani__7d82a6f3.png';

export function getUnitLogoSrc(unit: UnitCode): string {
  return resolveAssetSrc(unit === 'SMKS' ? LOGO_SMKS_SRC : LOGO_YAYASAN_SRC);
}

export function getUnitLogoAlt(unit: UnitCode): string {
  if (unit === 'SMKS') return 'Logo SMKS Giat Bangun Negeri';
  if (unit === 'SMPS') return 'Logo Yayasan — SMPS Giat Bangun Negeri';
  return 'Logo Yayasan — SDS Giat Bangun Negeri';
}

interface LogoProps {
  className?: string;
}

export const YayasanLogo: React.FC<LogoProps> = ({ className = 'w-12 h-12' }) => (
  <img
    src={resolveAssetSrc(LOGO_YAYASAN_SRC)}
    alt="Logo Yayasan Giat Bangun Negeri"
    className={`object-contain shrink-0 ${className}`}
  />
);

export const TutWuriLogo: React.FC<LogoProps> = ({ className = 'w-12 h-12' }) => (
  <img
    src={resolveAssetSrc(LOGO_TUTWURI_SRC)}
    alt="Logo Tut Wuri Handayani"
    className={`object-contain shrink-0 ${className}`}
  />
);

export const UnitLogo: React.FC<LogoProps & { unit: UnitCode }> = ({ unit, className = 'w-12 h-12' }) => (
  <img
    src={getUnitLogoSrc(unit)}
    alt={getUnitLogoAlt(unit)}
    className={`object-contain shrink-0 ${className}`}
  />
);
