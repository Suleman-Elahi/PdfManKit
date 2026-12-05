/**
 * Central place for public-facing links and metadata.
 * Replace `donateUrl` with your own support page (GitHub Sponsors, Ko-fi,
 * Buy Me a Coffee, Stripe Payment Link, etc.) before shipping.
 */
export const SITE = {
  name: 'PdfManKit',
  tagline: 'Private PDF tools that run entirely in your browser.',
  description:
    'Merge, split, edit, sign, protect, compress and convert PDFs without uploading them. Every tool runs on your device in your browser.',
  donateUrl: 'https://github.com/sponsors/Suleman-Elahi',
  repositoryUrl: 'https://github.com/Suleman-Elahi/PdfManKit',
  contactUrl: 'https://github.com/Suleman-Elahi/PdfManKit/issues',
  updatedLabel: 'December 2026',
} as const;

export type AppPage = 'overview' | 'studio' | 'privacy' | 'terms';
