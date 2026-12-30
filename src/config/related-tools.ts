import type { MessageKey } from '@/locales/messages';

/** One external tool listed in the "related tools" sidebar. */
export interface RelatedTool {
  id: string;
  name: string;
  url: string;
  favicon: string;
  descKey: MessageKey;
}

/** Tools shown in the related-tools sidebar on the home page. */
export const RELATED_TOOLS: RelatedTool[] = [
  {
    id: 'bg2x',
    name: 'bg2x',
    url: 'https://bg2x.itea.dev/',
    favicon: 'https://bg2x.itea.dev/favicon.png',
    descKey: 'relatedToolBg2xDesc',
  },
  {
    id: 'bgx',
    name: 'bgx',
    url: 'https://bgx.itea.dev/',
    favicon: 'https://bgx.itea.dev/favicon.png',
    descKey: 'relatedToolBgxDesc',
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
