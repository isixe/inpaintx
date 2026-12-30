import type { MessageKey } from '@/locales/messages';

/** One external tool listed on the related-tools settings page. */
export interface RelatedTool {
  id: string;
  name: string;
  url: string;
  favicon: string;
  descKey: MessageKey;
}

/** Tools shown on the related-tools settings page; favicons load from each tool's site. */
export const RELATED_TOOLS: RelatedTool[] = [
  {
    id: 'bgx',
    name: 'bgx',
    url: 'https://bgx.itea.dev/',
    favicon: 'https://bgx.itea.dev/favicon.png',
    descKey: 'relatedToolBgxDesc',
  },
  {
    id: 'bg2x',
    name: 'bg2x',
    url: 'https://bg2x.itea.dev/',
    favicon: 'https://bg2x.itea.dev/favicon.png',
    descKey: 'relatedToolBg2xDesc',
  },
  {
    id: 'image-dash',
    name: 'ImageDash',
    url: 'https://image-dash.itea.dev/',
    favicon: 'https://image-dash.itea.dev/favicon.ico',
    descKey: 'relatedToolImageDashDesc',
  },
  {
    id: 'picnook',
    name: 'PicNook',
    url: 'https://picnook.itea.dev/',
    favicon: 'https://picnook.itea.dev/favicon.png',
    descKey: 'relatedToolPicNookDesc',
  },
];
