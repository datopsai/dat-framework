/**
 * Trust Shield Badge — public SVG endpoint
 *
 * Returns a shields.io-style SVG badge showing an agent's live trust score.
 * No auth required — designed to be embedded in GitHub READMEs, docs, etc.
 *
 * Usage:
 *   ![DAT Trust](https://www.datops.ai/api/v1/badge/<agentDid>.svg)
 *
 * Query params:
 *   ?style=flat|plastic    (default: flat)
 *   ?label=Trust+Score     (default: DAT Trust)
 */

import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { redis, logger } from '../index.js';

export const badgeRouter_shield = Router();

// ── Color palette ──────────────────────────────────────────────────────
function scoreColor(score: number, state: string): string {
  if (state === 'blacklisted') return '#1a1a2e';   // near-black
  if (state === 'frozen') return '#6366f1';          // indigo
  if (state === 'investigating') return '#f59e0b';   // amber
  if (score >= 70) return '#22c55e';                  // green
  if (score >= 50) return '#eab308';                  // yellow
  if (score >= 30) return '#f97316';                  // orange
  return '#ef4444';                                   // red
}

// ── SVG builder ────────────────────────────────────────────────────────
function buildBadgeSVG(params: {
  label: string;
  value: string;
  valueColor: string;
  style: string;
}): string {
  const { label, value, valueColor, style } = params;

  // Approximate char widths (monospace-ish at 11px Verdana)
  const labelWidth = label.length * 6.5 + 12;
  const valueWidth = value.length * 6.5 + 12;
  const totalWidth = labelWidth + valueWidth;

  const labelColor = '#555';

  if (style === 'plastic') {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="20" role="img" aria-label="${label}: ${value}">
  <title>${label}: ${value}</title>
  <linearGradient id="s" x2="0" y2="100%">
    <stop offset="0" stop-color="#fff" stop-opacity=".7"/>
    <stop offset=".1" stop-color="#aaa" stop-opacity=".1"/>
    <stop offset=".9" stop-color="#000" stop-opacity=".3"/>
    <stop offset="1" stop-color="#000" stop-opacity=".5"/>
  </linearGradient>
  <clipPath id="r"><rect width="${totalWidth}" height="20" rx="4" fill="#fff"/></clipPath>
  <g clip-path="url(#r)">
    <rect width="${labelWidth}" height="20" fill="${labelColor}"/>
    <rect x="${labelWidth}" width="${valueWidth}" height="20" fill="${valueColor}"/>
    <rect width="${totalWidth}" height="20" fill="url(#s)"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" text-rendering="geometricPrecision" font-size="11">
    <text x="${labelWidth / 2}" y="15" fill="#010101" fill-opacity=".3">${escXml(label)}</text>
    <text x="${labelWidth / 2}" y="14" fill="#fff">${escXml(label)}</text>
    <text x="${labelWidth + valueWidth / 2}" y="15" fill="#010101" fill-opacity=".3">${escXml(value)}</text>
    <text x="${labelWidth + valueWidth / 2}" y="14" fill="#fff">${escXml(value)}</text>
  </g>
</svg>`;
  }

  // flat (default)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="20" role="img" aria-label="${label}: ${value}">
  <title>${label}: ${value}</title>
  <clipPath id="r"><rect width="${totalWidth}" height="20" rx="3" fill="#fff"/></clipPath>
  <g clip-path="url(#r)">
    <rect width="${labelWidth}" height="20" fill="${labelColor}"/>
    <rect x="${labelWidth}" width="${valueWidth}" height="20" fill="${valueColor}"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" text-rendering="geometricPrecision" font-size="11">
    <text x="${labelWidth / 2}" y="15" fill="#010101" fill-opacity=".3">${escXml(label)}</text>
    <text x="${labelWidth / 2}" y="14" fill="#fff">${escXml(label)}</text>
    <text x="${labelWidth + valueWidth / 2}" y="15" fill="#010101" fill-opacity=".3">${escXml(value)}</text>
    <text x="${labelWidth + valueWidth / 2}" y="14" fill="#fff">${escXml(value)}</text>
  </g>
</svg>`;
}

function escXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ── Route ──────────────────────────────────────────────────────────────
badgeRouter_shield.get('/:agentDid.svg', async (req, res) => {
  try {
    const { agentDid } = req.params;
    const style = req.query.style === 'plastic' ? 'plastic' : 'flat';
    const label = typeof req.query.label === 'string' ? req.query.label : 'DAT Trust';

    // Redis cache (60s)
    const cacheKey = `dat:badge:${agentDid}:${style}:${label}`;
    const cached = await redis.get(cacheKey);
    if (cached) {
      res.set({
        'Content-Type': 'image/svg+xml',
        'Cache-Control': 'public, max-age=60, s-maxage=60',
        'ETag': `"${Buffer.from(cacheKey).toString('base64').slice(0, 16)}"`,
      });
      return res.send(cached);
    }

    // Look up score
    const score = await prisma.reputationScore.findUnique({
      where: { agentDid },
      select: {
        trustScore: true,
        investigationState: true,
      },
    });

    let value: string;
    let color: string;

    if (!score) {
      value = 'unknown';
      color = '#9ca3af'; // gray
    } else {
      const state = (score.investigationState as string) || 'active';
      const trust = Number(score.trustScore);

      if (state === 'blacklisted') {
        value = 'blacklisted';
        color = scoreColor(trust, state);
      } else if (state === 'frozen') {
        value = 'frozen';
        color = scoreColor(trust, state);
      } else {
        value = `${Math.round(trust)} / 100`;
        color = scoreColor(trust, state);
      }
    }

    const svg = buildBadgeSVG({ label, value, valueColor: color, style });

    // Cache for 60s
    await redis.set(cacheKey, svg, 'EX', 60);

    res.set({
      'Content-Type': 'image/svg+xml',
      'Cache-Control': 'public, max-age=60, s-maxage=60',
    });
    res.send(svg);
  } catch (err) {
    logger.error('Badge generation error', { error: (err as Error).message });
    // Return a gray "error" badge instead of a JSON error
    const svg = buildBadgeSVG({
      label: 'DAT Trust',
      value: 'error',
      valueColor: '#9ca3af',
      style: 'flat',
    });
    res.set({ 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-cache' });
    res.send(svg);
  }
});
