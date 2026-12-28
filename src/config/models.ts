/**
 * Model registry data. Download links, names, sizes only —
 * types, descriptions (i18n) and helpers live in `src/lib/config.ts`.
 *
 * Inpainting models are organized into family groups (LaMa, MI-GAN, …) that
 * surface as section headings in the model pickers; the flat `MODELS` list is
 * derived from these groups in `src/lib/config.ts`. The MobileSAM group lists
 * the region detection models shown on their own tab in settings.
 */
import type { ModelGroupDescriptor } from '../lib/config';

const HF_SAM_BASE = 'https://huggingface.co/hkn1304/mobilesam-onnx/resolve/main';
const MS_SAM_BASE = 'https://www.modelscope.cn/models/Rokaa111/mobilesam-onnx/resolve/master';

export const MODEL_GROUPS: ModelGroupDescriptor[] = [
  {
    id: 'migan',
    label: 'MI-GAN',
    models: [
      {
        id: 'migan-512',
        label: 'MI-GAN 512',
        name: 'migan.onnx',
        inputSize: 512,
        expectedBytes: 29_546_882,
        // MI-GAN takes raw uint8 RGB plus an INVERTED mask (255 = keep, 0 = repaint).
        input: 'image-mask-u8',
        descKey: 'modelDescMigan',
        sources: 'https://huggingface.co/andraniksargsyan/migan/resolve/main/migan.onnx',
        mirrors: ['https://www.modelscope.cn/models/Rokaa111/migan/resolve/master/migan.onnx'],
      },
    ],
  },
  {
    id: 'lama',
    label: 'LaMa',
    models: [
      {
        id: 'lama-512-int8',
        label: 'LaMa 512 · INT8',
        name: 'lama_512_int8.onnx',
        inputSize: 512,
        expectedBytes: 62_074_990,
        input: 'lama-packed',
        descKey: 'modelDescLamaInt8',
        sources: 'https://huggingface.co/g-ronimo/lama/resolve/main/lama_512_int8.onnx',
        mirrors: ['https://www.modelscope.cn/models/Rokaa111/lama/resolve/master/lama_512_int8.onnx'],
      },
      {
        id: 'lama-512-fp16',
        label: 'LaMa 512 · FP16',
        name: 'lama_512_fp16.onnx',
        inputSize: 512,
        expectedBytes: 106_559_381,
        input: 'lama-packed',
        descKey: 'modelDescLamaFp16',
        sources: 'https://huggingface.co/g-ronimo/lama/resolve/main/lama_512_fp16.onnx',
        mirrors: ['https://www.modelscope.cn/models/Rokaa111/lama/resolve/master/lama_512_fp16.onnx'],
      },
      {
        id: 'lama-dynamic-512',
        label: 'LaMa Dynamic · FP16',
        name: 'lama_fp16w.onnx',
        inputSize: 512,
        expectedBytes: 102_527_873,
        // Dynamic-shape LaMa export: intact f32 RGB in [0,1] plus a mask channel
        // (1 = repaint); the output comes back in [0, 255].
        input: 'image-mask-f32',
        descKey: 'modelDescLamaDynamic',
        sources: 'https://huggingface.co/AUXOUT-TEAM/agit-lama-inpainting/resolve/main/lama_fp16w.onnx',
        mirrors: ['https://www.modelscope.cn/models/Rokaa111/lama-dynamic/resolve/master/lama_fp16w.onnx'],
      },
    ],
  },
];

/**
 * Region segmentation models (MobileSAM click-to-detect). Their `input` field
 * is a placeholder to satisfy `ModelDescriptor`; the SAM worker has its own
 * tensor protocol (see `src/lib/sam.ts`).
 */
export const SAM_MODEL_GROUP: ModelGroupDescriptor = {
  id: 'mobilesam',
  label: 'MobileSAM',
  models: [
    {
      id: 'sam-encoder',
      label: 'MobileSAM · Encoder',
      name: 'mobile_sam_encoder.onnx',
      inputSize: 1024,
      expectedBytes: 28_016_162,
      input: 'image-mask-f32',
      descKey: 'modelDescSamEncoder',
      sources: `${HF_SAM_BASE}/mobile_sam_encoder.onnx`,
      mirrors: [`${MS_SAM_BASE}/mobile_sam_encoder.onnx`],
    },
    {
      id: 'sam-decoder',
      label: 'MobileSAM · Decoder',
      name: 'mobile_sam_decoder.onnx',
      inputSize: 1024,
      expectedBytes: 16_500_644,
      input: 'image-mask-f32',
      descKey: 'modelDescSamDecoder',
      sources: `${HF_SAM_BASE}/mobile_sam_decoder.onnx`,
      mirrors: [`${MS_SAM_BASE}/mobile_sam_decoder.onnx`],
    },
  ],
};
