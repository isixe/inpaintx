import type { MessageKey } from '@/locales/messages';

/** One external tool listed on the related-tools settings page. */
export interface RelatedTool {
  id: string;
  name: string;
  url: string;
  favicon: string;
  descKey: MessageKey;
}

/** Tools shown on the related-tools settings page; favicons are self-hosted. */
export const RELATED_TOOLS: RelatedTool[] = [
  {
    id: 'bgx',
    name: 'bgx',
    url: 'https://bgx.itea.dev/',
    favicon: '/images/related-tools/bgx.png',
    descKey: 'relatedToolBgxDesc',
  },
  {
    id: 'bg2x',
    name: 'bg2x',
    url: 'https://bg2x.itea.dev/',
    favicon: '/images/related-tools/bg2x.png',
    descKey: 'relatedToolBg2xDesc',
  },
  {
    id: 'image-dash',
    name: 'ImageDash',
    url: 'https://image-dash.itea.dev/',
    favicon: '/images/related-tools/image-dash.png',
    descKey: 'relatedToolImageDashDesc',
  },
  {
    id: 'picnook',
    name: 'PicNook',
    url: 'https://picnook.itea.dev/',
    favicon: '/images/related-tools/picnook.png',
    descKey: 'relatedToolPicNookDesc',
  },
];
