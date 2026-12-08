import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const outDir = path.join(repoRoot, 'assets', 'icons');

interface IconSpec {
  slug: string;
  bgStart: string;
  bgMid: string;
  bgEnd: string;
  glowColor: string;
  accentLight: string;
  accentDeep: string;
  glyphSvg: string;
}

const ICONS: IconSpec[] = [
  {
    slug: 'google-ads-transparency-scraper',
    bgStart: '#0F172A',
    bgMid: '#1E1B4B',
    bgEnd: '#2563EB',
    glowColor: '#38BDF8',
    accentLight: '#BAE6FD',
    accentDeep: '#38BDF8',
    glyphSvg: `
      <!-- Radar concentric rings on right -->
      <g opacity="0.9">
        <path d="M322 184 A82 82 0 0 1 322 328" fill="none" stroke="url(#accent)" stroke-width="14" stroke-linecap="round" opacity="0.45"/>
        <path d="M298 206 A54 54 0 0 1 298 306" fill="none" stroke="url(#accent)" stroke-width="14" stroke-linecap="round" opacity="0.8"/>
        <circle cx="290" cy="256" r="12" fill="#E0F2FE"/>
      </g>
      <!-- Sleek Megaphone -->
      <g filter="url(#softShadow)">
        <path d="M128 228 C128 214 139 204 153 204 L194 204 L286 154 C296 148 308 156 308 168 L308 344 C308 356 296 364 286 358 L194 308 L153 308 C139 308 128 298 128 284 Z" fill="url(#whiteGlass)"/>
        <path d="M168 308 L190 364 C194 374 206 378 216 374 L228 369 C237 365 241 354 237 344 L220 308 Z" fill="url(#accent)"/>
        <line x1="196" y1="204" x2="196" y2="308" stroke="#1E3A8A" stroke-opacity="0.28" stroke-width="8"/>
      </g>
      <!-- Glass radar lens badge -->
      <circle cx="348" cy="256" r="56" fill="#0EA5E9" fill-opacity="0.22" stroke="#E0F2FE" stroke-opacity="0.7" stroke-width="7"/>
      <circle cx="348" cy="256" r="30" fill="none" stroke="#7DD3FC" stroke-width="6" stroke-dasharray="14 8"/>
      <circle cx="348" cy="256" r="10" fill="#FFFFFF"/>
    `,
  },
  {
    slug: 'youtube-transcript-extractor',
    bgStart: '#2A080C',
    bgMid: '#7F1D1D',
    bgEnd: '#DC2626',
    glowColor: '#FB7185',
    accentLight: '#FECDD3',
    accentDeep: '#FDA4AF',
    glyphSvg: `
      <!-- Floating glass transcript card -->
      <rect x="114" y="138" width="284" height="236" rx="44" fill="#FFFFFF" fill-opacity="0.14" stroke="#FFFFFF" stroke-opacity="0.35" stroke-width="6"/>
      <!-- Bold Play button badge -->
      <g filter="url(#softShadow)">
        <rect x="152" y="166" width="124" height="86" rx="24" fill="url(#whiteGlass)"/>
        <path d="M202 187 L240 209 L202 231 Z" fill="#DC2626"/>
      </g>
      <!-- Subtitle waveform / text lines -->
      <rect x="296" y="178" width="68" height="16" rx="8" fill="#FFE4E6" opacity="0.95"/>
      <rect x="296" y="210" width="48" height="16" rx="8" fill="#FECDD3" opacity="0.75"/>
      <rect x="152" y="280" width="212" height="18" rx="9" fill="url(#whiteGlass)"/>
      <rect x="152" y="316" width="152" height="18" rx="9" fill="#FECDD3" opacity="0.88"/>
      <circle cx="334" cy="325" r="10" fill="#FFFFFF"/>
    `,
  },
  {
    slug: 'apple-app-store-scraper',
    bgStart: '#081838',
    bgMid: '#1D4ED8',
    bgEnd: '#0EA5E9',
    glowColor: '#7DD3FC',
    accentLight: '#E0F2FE',
    accentDeep: '#38BDF8',
    glyphSvg: `
      <!-- Review speech bubble container -->
      <g filter="url(#softShadow)">
        <path d="M126 172 C126 142 150 118 180 118 L332 118 C362 118 386 142 386 172 L386 292 C386 322 362 346 332 346 L230 346 L168 392 C160 398 148 392 148 382 L148 346 C134 338 126 318 126 292 Z" fill="#FFFFFF" fill-opacity="0.18" stroke="#E0F2FE" stroke-opacity="0.5" stroke-width="6"/>
      </g>
      <!-- Faceted 5-point rating star -->
      <g filter="url(#softShadow)">
        <path d="M256 150 L282 204 L342 212 L298 254 L309 314 L256 286 L203 314 L214 254 L170 212 L230 204 Z" fill="url(#whiteGlass)"/>
        <path d="M256 150 L282 204 L342 212 L256 244 Z" fill="#FFFFFF" opacity="0.5"/>
      </g>
      <!-- Mini rating pips -->
      <circle cx="334" cy="378" r="13" fill="#7DD3FC"/>
      <circle cx="368" cy="378" r="13" fill="#BAE6FD" opacity="0.7"/>
      <circle cx="300" cy="378" r="13" fill="#FFFFFF"/>
    `,
  },
  {
    slug: 'google-news-rss-scraper',
    bgStart: '#0B1324',
    bgMid: '#0F3D4C',
    bgEnd: '#0D9488',
    glowColor: '#2DD4BF',
    accentLight: '#CCFBF1',
    accentDeep: '#2DD4BF',
    glyphSvg: `
      <!-- Live broadcast signal arcs top-right -->
      <path d="M312 122 A82 82 0 0 1 392 202" fill="none" stroke="#5EEAD4" stroke-width="14" stroke-linecap="round" opacity="0.45"/>
      <path d="M312 154 A50 50 0 0 1 360 202" fill="none" stroke="#CCFBF1" stroke-width="14" stroke-linecap="round" opacity="0.88"/>
      <!-- Folded Newspaper Card -->
      <g filter="url(#softShadow)">
        <rect x="118" y="164" width="234" height="224" rx="34" fill="url(#whiteGlass)"/>
        <rect x="148" y="198" width="94" height="72" rx="16" fill="#0D9488"/>
        <rect x="258" y="202" width="66" height="16" rx="8" fill="#0F766E" opacity="0.55"/>
        <rect x="258" y="232" width="52" height="16" rx="8" fill="#0F766E" opacity="0.4"/>
        <rect x="148" y="294" width="176" height="18" rx="9" fill="#0F172A" opacity="0.22"/>
        <rect x="148" y="328" width="136" height="18" rx="9" fill="#0F172A" opacity="0.16"/>
      </g>
      <!-- Live indicator dot -->
      <circle cx="320" cy="196" r="18" fill="#14B8A6" stroke="#FFFFFF" stroke-width="6"/>
    `,
  },
  {
    slug: 'shopify-store-products-scraper',
    bgStart: '#052318',
    bgMid: '#065F46',
    bgEnd: '#10B981',
    glowColor: '#6EE7B7',
    accentLight: '#D1FAE5',
    accentDeep: '#34D399',
    glyphSvg: `
      <!-- Bag handle -->
      <path d="M196 184 C196 138 222 114 256 114 C290 114 316 138 316 184" fill="none" stroke="#D1FAE5" stroke-width="18" stroke-linecap="round"/>
      <!-- Shopping Bag Body -->
      <g filter="url(#softShadow)">
        <path d="M148 184 L364 184 L382 356 C384 374 370 390 352 390 L160 390 C142 390 128 374 130 356 Z" fill="url(#whiteGlass)"/>
        <path d="M256 184 L364 184 L382 356 C384 374 370 390 352 390 L256 390 Z" fill="#10B981" fill-opacity="0.12"/>
      </g>
      <!-- Price Tag Spark Inside Bag -->
      <g transform="translate(256, 286) rotate(-14)">
        <path d="M-46 -32 L14 -32 L54 0 L14 32 L-46 32 C-54 32 -60 26 -60 18 L-60 -18 C-60 -26 -54 -32 -46 -32 Z" fill="#059669"/>
        <circle cx="18" cy="0" r="10" fill="#ECFDF5"/>
      </g>
    `,
  },
  {
    slug: 'website-contact-email-scraper',
    bgStart: '#1D0A3E',
    bgMid: '#4C1D95',
    bgEnd: '#7C3AED',
    glowColor: '#C4B5FD',
    accentLight: '#EDE9FE',
    accentDeep: '#A78BFA',
    glyphSvg: `
      <!-- Orbital network ring -->
      <ellipse cx="256" cy="256" rx="164" ry="86" transform="rotate(-24 256 256)" fill="none" stroke="#DDD6FE" stroke-opacity="0.4" stroke-width="8"/>
      <circle cx="392" cy="188" r="14" fill="#FDE68A"/>
      <circle cx="122" cy="322" r="12" fill="#C4B5FD"/>
      <!-- Crisp Envelope -->
      <g filter="url(#softShadow)">
        <rect x="122" y="168" width="268" height="176" rx="30" fill="url(#whiteGlass)"/>
        <path d="M138 188 L256 274 L374 188" fill="none" stroke="#6D28D9" stroke-width="18" stroke-linecap="round" stroke-linejoin="round"/>
      </g>
      <!-- Signal node badge -->
      <circle cx="356" cy="326" r="34" fill="#F59E0B" stroke="#FFFFFF" stroke-width="7"/>
      <circle cx="356" cy="326" r="10" fill="#FFFFFF"/>
    `,
  },
  {
    slug: 'google-play-store-scraper',
    bgStart: '#042326',
    bgMid: '#0F766E',
    bgEnd: '#14B8A6',
    glowColor: '#5EEAD4',
    accentLight: '#CCFBF1',
    accentDeep: '#2DD4BF',
    glyphSvg: `
      <!-- Faceted Prism Play Triangle -->
      <g filter="url(#softShadow)">
        <path d="M156 132 C156 118 172 110 184 117 L374 236 C386 244 386 262 374 270 L184 389 C172 396 156 388 156 374 Z" fill="url(#whiteGlass)"/>
        <!-- Inner prism facet cuts -->
        <path d="M162 126 L284 253 L162 380" fill="none" stroke="#0D9488" stroke-opacity="0.32" stroke-width="10"/>
        <path d="M284 253 L376 253" fill="none" stroke="#0D9488" stroke-opacity="0.28" stroke-width="10"/>
      </g>
      <!-- Floating review star badge -->
      <circle cx="352" cy="160" r="46" fill="#0F766E" stroke="#CCFBF1" stroke-width="7"/>
      <path d="M352 132 L360 149 L379 152 L365 165 L368 184 L352 175 L336 184 L339 165 L325 152 L344 149 Z" fill="#FFFFFF"/>
    `,
  },
  {
    slug: 'youtube-search-comments-scraper',
    bgStart: '#320512',
    bgMid: '#881337',
    bgEnd: '#E11D48',
    glowColor: '#FDA4AF',
    accentLight: '#FFE4E6',
    accentDeep: '#FB7185',
    glyphSvg: `
      <!-- Search Magnifier Ring -->
      <g filter="url(#softShadow)">
        <circle cx="228" cy="228" r="96" fill="#FFFFFF" fill-opacity="0.16" stroke="url(#whiteGlass)" stroke-width="20"/>
        <line x1="298" y1="298" x2="372" y2="372" stroke="url(#whiteGlass)" stroke-width="28" stroke-linecap="round"/>
      </g>
      <!-- Play triangle inside magnifier -->
      <path d="M208 188 L266 228 L208 268 Z" fill="#FFFFFF"/>
      <!-- Comment bubble pill top-right -->
      <g filter="url(#softShadow)">
        <rect x="294" y="114" width="102" height="72" rx="22" fill="url(#whiteGlass)"/>
        <path d="M322 184 L310 206 L342 184 Z" fill="#FFFFFF"/>
        <circle cx="326" cy="150" r="8" fill="#E11D48"/>
        <circle cx="345" cy="150" r="8" fill="#E11D48" opacity="0.7"/>
        <circle cx="364" cy="150" r="8" fill="#E11D48" opacity="0.45"/>
      </g>
    `,
  },
  {
    slug: 'google-autocomplete-scraper',
    bgStart: '#330E05',
    bgMid: '#9A3412',
    bgEnd: '#EA580C',
    glowColor: '#FDBA74',
    accentLight: '#FFEDD5',
    accentDeep: '#FB923C',
    glyphSvg: `
      <!-- Top Search Bar Pill -->
      <g filter="url(#softShadow)">
        <rect x="108" y="130" width="296" height="72" rx="36" fill="url(#whiteGlass)"/>
        <circle cx="154" cy="166" r="16" fill="none" stroke="#EA580C" stroke-width="8"/>
        <line x1="166" y1="178" x2="178" y2="190" stroke="#EA580C" stroke-width="8" stroke-linecap="round"/>
        <rect x="198" y="158" width="128" height="16" rx="8" fill="#EA580C" opacity="0.75"/>
      </g>
      <!-- Dropdown Autocomplete Suggestion Rows -->
      <rect x="128" y="224" width="256" height="156" rx="28" fill="#FFFFFF" fill-opacity="0.16" stroke="#FFEDD5" stroke-opacity="0.45" stroke-width="6"/>
      <rect x="158" y="252" width="196" height="20" rx="10" fill="#FFFFFF"/>
      <rect x="158" y="292" width="154" height="20" rx="10" fill="#FFEDD5" opacity="0.88"/>
      <rect x="158" y="332" width="114" height="20" rx="10" fill="#FED7AA" opacity="0.72"/>
      <!-- 4-point Sparkle -->
      <path d="M352 292 L360 314 L382 322 L360 330 L352 352 L344 330 L322 322 L344 314 Z" fill="#FEF08A"/>
    `,
  },
  {
    slug: 'ats-tech-jobs-scraper',
    bgStart: '#0E173A',
    bgMid: '#312E81',
    bgEnd: '#4F46E5',
    glowColor: '#818CF8',
    accentLight: '#E0E7FF',
    accentDeep: '#818CF8',
    glyphSvg: `
      <!-- Briefcase Handle -->
      <path d="M204 176 L204 148 C204 134 216 124 230 124 L282 124 C296 124 308 134 308 148 L308 176" fill="none" stroke="#E0E7FF" stroke-width="18" stroke-linecap="round"/>
      <!-- Briefcase Body -->
      <g filter="url(#softShadow)">
        <rect x="118" y="176" width="276" height="206" rx="34" fill="url(#whiteGlass)"/>
      </g>
      <!-- Ascending Hiring Growth Bars Inside Briefcase -->
      <rect x="166" y="290" width="38" height="58" rx="10" fill="#6366F1" opacity="0.55"/>
      <rect x="220" y="256" width="38" height="92" rx="10" fill="#4F46E5" opacity="0.78"/>
      <rect x="274" y="216" width="38" height="132" rx="10" fill="#4338CA"/>
      <!-- Signal Spark Arrow -->
      <path d="M332 232 L362 202 M338 202 L362 202 L362 226" fill="none" stroke="#4338CA" stroke-width="12" stroke-linecap="round" stroke-linejoin="round"/>
    `,
  },
  {
    slug: 'email-verifier-validator',
    bgStart: '#042414',
    bgMid: '#14532D',
    bgEnd: '#16A34A',
    glowColor: '#4ADE80',
    accentLight: '#DCFCE7',
    accentDeep: '#4ADE80',
    glyphSvg: `
      <!-- Shield Silhouette -->
      <g filter="url(#softShadow)">
        <path d="M256 108 L376 156 L376 254 C376 326 324 374 256 404 C188 374 136 326 136 254 L136 156 Z" fill="#FFFFFF" fill-opacity="0.16" stroke="#DCFCE7" stroke-opacity="0.55" stroke-width="8"/>
        <path d="M256 132 L354 172 L354 252 C354 312 310 352 256 378 C202 352 158 312 158 252 L158 172 Z" fill="url(#whiteGlass)"/>
      </g>
      <!-- Bold Verified Checkmark -->
      <path d="M204 258 L240 294 L314 214" fill="none" stroke="#15803D" stroke-width="26" stroke-linecap="round" stroke-linejoin="round"/>
      <!-- Subtle top-right mail accent pip -->
      <circle cx="364" cy="144" r="24" fill="#22C55E" stroke="#FFFFFF" stroke-width="6"/>
    `,
  },
  {
    slug: 'youtube-channel-videos-scraper',
    bgStart: '#360808',
    bgMid: '#991B1B',
    bgEnd: '#EA580C',
    glowColor: '#FDBA74',
    accentLight: '#FFEDD5',
    accentDeep: '#FB923C',
    glyphSvg: `
      <!-- Stacked Channel Video Cards -->
      <rect x="148" y="118" width="216" height="46" rx="18" fill="#FFFFFF" fill-opacity="0.28"/>
      <rect x="128" y="150" width="256" height="54" rx="22" fill="#FFFFFF" fill-opacity="0.45"/>
      <g filter="url(#softShadow)">
        <rect x="108" y="186" width="296" height="202" rx="34" fill="url(#whiteGlass)"/>
      </g>
      <!-- Video Grid & Bold Play Emblem -->
      <path d="M232 238 L302 282 L232 326 Z" fill="#DC2626"/>
      <!-- Shorts Lightning Badge Bottom Right -->
      <circle cx="358" cy="354" r="42" fill="#EA580C" stroke="#FFFFFF" stroke-width="7"/>
      <path d="M362 328 L342 358 L358 358 L354 380 L374 350 L358 350 Z" fill="#FFFFFF"/>
    `,
  },
  {
    slug: 'linkedin-ad-library-scraper',
    bgStart: '#07162B',
    bgMid: '#0C4A6E',
    bgEnd: '#0284C7',
    glowColor: '#38BDF8',
    accentLight: '#E0F2FE',
    accentDeep: '#38BDF8',
    glyphSvg: `
      <!-- B2B Ad Billboard Card -->
      <g filter="url(#softShadow)">
        <rect x="114" y="138" width="284" height="236" rx="34" fill="url(#whiteGlass)"/>
        <!-- Top Advertiser Bar -->
        <circle cx="164" cy="186" r="20" fill="#0284C7"/>
        <rect x="200" y="172" width="112" height="14" rx="7" fill="#0369A1" opacity="0.7"/>
        <rect x="200" y="194" width="72" height="10" rx="5" fill="#0369A1" opacity="0.38"/>
        <!-- Creative Media Preview Panel -->
        <rect x="144" y="226" width="224" height="116" rx="20" fill="#0EA5E9" fill-opacity="0.22" stroke="#0284C7" stroke-opacity="0.35" stroke-width="4"/>
        <!-- Chart / Creative Trend Inside Ad -->
        <path d="M174 314 L218 274 L256 296 L316 248" fill="none" stroke="#0284C7" stroke-width="14" stroke-linecap="round" stroke-linejoin="round"/>
        <circle cx="316" cy="248" r="10" fill="#0284C7"/>
      </g>
      <!-- Radar Lens Overlay -->
      <circle cx="364" cy="148" r="34" fill="#38BDF8" stroke="#FFFFFF" stroke-width="7"/>
      <circle cx="364" cy="148" r="12" fill="#FFFFFF"/>
    `,
  },
  {
    slug: 'website-markdown-rag-scraper',
    bgStart: '#0A0F1F',
    bgMid: '#312E81',
    bgEnd: '#0891B2',
    glowColor: '#22D3EE',
    accentLight: '#CFFAFE',
    accentDeep: '#22D3EE',
    glyphSvg: `
      <!-- Clean Document Sheet -->
      <g filter="url(#softShadow)">
        <path d="M144 118 L296 118 L368 190 L368 394 C368 402 362 408 354 408 L158 408 C150 408 144 402 144 394 Z" fill="url(#whiteGlass)"/>
        <path d="M296 118 L296 190 L368 190 Z" fill="#6366F1" fill-opacity="0.32"/>
      </g>
      <!-- Markdown Symbol Bars + Code Angle Brackets -->
      <path d="M188 268 L188 212 L218 248 L248 212 L248 268" fill="none" stroke="#312E81" stroke-width="18" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M298 212 L298 268 M276 246 L298 268 L320 246" fill="none" stroke="#0891B2" stroke-width="18" stroke-linecap="round" stroke-linejoin="round"/>
      <rect x="184" y="308" width="144" height="18" rx="9" fill="#312E81" opacity="0.28"/>
      <rect x="184" y="342" width="102" height="18" rx="9" fill="#0891B2" opacity="0.4"/>
      <!-- AI Spark -->
      <path d="M372 316 L380 338 L402 346 L380 354 L372 376 L364 354 L342 346 L364 338 Z" fill="#67E8F9"/>
    `,
  },
];

function buildSvg(spec: IconSpec): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${spec.bgStart}"/>
      <stop offset="52%" stop-color="${spec.bgMid}"/>
      <stop offset="100%" stop-color="${spec.bgEnd}"/>
    </linearGradient>
    <radialGradient id="spot" cx="24%" cy="18%" r="72%">
      <stop offset="0%" stop-color="${spec.glowColor}" stop-opacity="0.46"/>
      <stop offset="55%" stop-color="${spec.glowColor}" stop-opacity="0.08"/>
      <stop offset="100%" stop-color="${spec.bgStart}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="bottomGlow" cx="84%" cy="88%" r="60%">
      <stop offset="0%" stop-color="${spec.accentLight}" stop-opacity="0.24"/>
      <stop offset="100%" stop-color="${spec.bgEnd}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="whiteGlass" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF"/>
      <stop offset="100%" stop-color="${spec.accentLight}"/>
    </linearGradient>
    <linearGradient id="accent" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${spec.accentLight}"/>
      <stop offset="100%" stop-color="${spec.accentDeep}"/>
    </linearGradient>
    <filter id="softShadow" x="-15%" y="-15%" width="130%" height="135%">
      <feDropShadow dx="0" dy="14" stdDeviation="14" flood-color="#020617" flood-opacity="0.34"/>
    </filter>
  </defs>
  <!-- Full-bleed rich gradient canvas -->
  <rect width="512" height="512" fill="url(#bg)"/>
  <rect width="512" height="512" fill="url(#spot)"/>
  <rect width="512" height="512" fill="url(#bottomGlow)"/>
  <!-- Subtle architectural corner rings -->
  <circle cx="448" cy="64" r="144" fill="none" stroke="#FFFFFF" stroke-opacity="0.06" stroke-width="2"/>
  <circle cx="64" cy="448" r="168" fill="none" stroke="#FFFFFF" stroke-opacity="0.05" stroke-width="2"/>
  <!-- Inner frosted glass frame highlight -->
  <rect x="28" y="28" width="456" height="456" rx="92" fill="#FFFFFF" fill-opacity="0.045" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="3"/>
  ${spec.glyphSvg}
</svg>`;
}

async function main() {
  await fs.mkdir(outDir, { recursive: true });
  for (const spec of ICONS) {
    const svg = buildSvg(spec);
    const resvg = new Resvg(svg, {
      fitTo: { mode: 'width', value: 512 },
    });
    const pngData = resvg.render();
    const pngBuf = pngData.asPng();
    if (pngData.width !== 512 || pngData.height !== 512 || pngBuf.byteLength < 1024) {
      throw new Error(`Rendered icon for ${spec.slug} failed 512x512 integrity check`);
    }
    const targetPath = path.join(outDir, `${spec.slug}.png`);
    const tempPath = `${targetPath}.${process.pid}.tmp`;
    await fs.writeFile(tempPath, pngBuf);
    await fs.rename(tempPath, targetPath);
    console.log(`[OK] ${spec.slug}.png (${(pngBuf.byteLength / 1024).toFixed(1)} KB)`);
  }
  const actorDirs = (await fs.readdir(path.join(repoRoot, 'actors'), { withFileTypes: true }).catch(() => []))
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
  const iconSlugs = new Set(ICONS.map((s) => s.slug));
  const missingIcons = actorDirs.filter((slug) => !iconSlugs.has(slug));
  if (missingIcons.length > 0) {
    console.warn(`[WARN] Actors missing custom icon spec in scripts/generate-icons.ts: ${missingIcons.join(', ')}`);
  }
  console.log(`\nGenerated ${ICONS.length} icons in ${outDir}`);
}

main().catch((err) => {
  console.error(`[ERROR] Icon generation failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
