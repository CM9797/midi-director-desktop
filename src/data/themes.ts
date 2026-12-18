export type AppThemeId =
  | 'foh-obsidian'
  | 'studio-slate'
  | 'megachurch-broadcast'
  | 'av-integrator'
  | 'seasoned-engineer'
  | 'tech-head'
  | 'rock-metal'
  | 'theater-dmx';

export interface AppThemeDefinition {
  id: AppThemeId;
  name: string;
  niche: string;
  tagline: string;
  mode: 'dark' | 'light';
  swatches: {
    canvas: string;
    surface: string;
    accent: string;
    accentSoft: string;
  };
}

export const APP_THEMES: AppThemeDefinition[] = [
  {
    id: 'foh-obsidian',
    name: 'FOH Obsidian',
    niche: 'Generic Dark',
    tagline: 'Sleek broadcast obsidian slate with electric cyan signal routing.',
    mode: 'dark',
    swatches: {
      canvas: '#090E17',
      surface: '#101827',
      accent: '#06B6D4',
      accentSoft: '#22D3EE',
    },
  },
  {
    id: 'studio-slate',
    name: 'Daylight Rack',
    niche: 'Generic Light',
    tagline: 'High-contrast matte light mode built for bright load-ins and rack commissioning.',
    mode: 'light',
    swatches: {
      canvas: '#EEF2F7',
      surface: '#FFFFFF',
      accent: '#0284C7',
      accentSoft: '#0369A1',
    },
  },
  {
    id: 'megachurch-broadcast',
    name: 'Mega Church Sanctuary',
    niche: 'Mega Churches',
    tagline: 'Velvet midnight booth slate with warm sanctuary stage-wash gold accents.',
    mode: 'dark',
    swatches: {
      canvas: '#0C0A15',
      surface: '#161224',
      accent: '#F59E0B',
      accentSoft: '#FBBF24',
    },
  },
  {
    id: 'av-integrator',
    name: 'Integrator Blueprint',
    niche: 'AV Integrators',
    tagline: 'Precision architectural CAD navy with schematic blue crosspoint lines.',
    mode: 'dark',
    swatches: {
      canvas: '#06101B',
      surface: '#0C1C2E',
      accent: '#0EA5E9',
      accentSoft: '#38BDF8',
    },
  },
  {
    id: 'seasoned-engineer',
    name: 'Seasoned FOH Console',
    niche: 'Seasoned Engineers',
    tagline: 'Matte carbon hardware rack with calm, zero-fatigue console emerald metering.',
    mode: 'dark',
    swatches: {
      canvas: '#101214',
      surface: '#191C20',
      accent: '#10B981',
      accentSoft: '#34D399',
    },
  },
  {
    id: 'tech-head',
    name: 'Tech Head Oscilloscope',
    niche: 'Tech Heads',
    tagline: 'Pitch-black CRT terminal palette with razor-sharp phosphor lime signals.',
    mode: 'dark',
    swatches: {
      canvas: '#050A07',
      surface: '#0B150E',
      accent: '#84CC16',
      accentSoft: '#A3E635',
    },
  },
  {
    id: 'rock-metal',
    name: 'Touring Roadcase',
    niche: 'Rock & Metal Bands',
    tagline: 'Charcoal touring flight-case matte with high-voltage tube-amp crimson.',
    mode: 'dark',
    swatches: {
      canvas: '#11090A',
      surface: '#1C1012',
      accent: '#EF4444',
      accentSoft: '#F87171',
    },
  },
  {
    id: 'theater-dmx',
    name: 'Theater DMX Ultraviolet',
    niche: 'Theater & Live Electronic',
    tagline: 'Blackout proscenium booth dark mode with sleek stage ultraviolet highlights.',
    mode: 'dark',
    swatches: {
      canvas: '#0C0816',
      surface: '#161026',
      accent: '#A855F7',
      accentSoft: '#C084FC',
    },
  },
];
