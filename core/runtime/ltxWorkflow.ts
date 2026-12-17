/**
 * LTX-2.5 text-to-video as a ComfyUI API workflow (the one saved on this PC for vertical 512x896 clips), with the
 * knobs a narrated-video scene needs: prompt, size, length and seed. The two-stage graph renders at a quarter of the
 * final size and upsamples x2 in latent space, which is what lets a 22B model fit one 24 GB card. Nothing here
 * downloads a model: validateWorkflow() checks every loader against what ComfyUI really lists, and a missing model
 * makes the scene fall back to a picture, said out loud.
 */
import type { Workflow } from './comfyWorkflows';

const LTX_T2V_API: Workflow = {
  "1": {
    "class_type": "UNETLoader",
    "inputs": {
      "unet_name": "ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors",
      "weight_dtype": "default"
    }
  },
  "2": {
    "class_type": "VAELoader",
    "inputs": {
      "vae_name": "ltx-2.5-video-vae-bf16.safetensors"
    }
  },
  "3": {
    "class_type": "VAELoader",
    "inputs": {
      "vae_name": "ltx-2.5-audio-vae-bf16.safetensors"
    }
  },
  "4": {
    "class_type": "CLIPLoader",
    "inputs": {
      "clip_name": "gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors",
      "type": "ltxv",
      "device": "default"
    }
  },
  "5": {
    "class_type": "LatentUpscaleModelLoader",
    "inputs": {
      "model_name": "ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors"
    }
  },
  "6": {
    "class_type": "CLIPTextEncode",
    "inputs": {
      "text": "cinematic close-up of a cup of coffee on a wooden table, steam rising, morning sunlight through a window, shallow depth of field",
      "clip": [
        "4",
        0
      ]
    }
  },
  "7": {
    "class_type": "CLIPTextEncode",
    "inputs": {
      "text": "pc game, console game, video game, cartoon, childish, ugly",
      "clip": [
        "4",
        0
      ]
    }
  },
  "8": {
    "class_type": "LTXVConditioning",
    "inputs": {
      "positive": [
        "6",
        0
      ],
      "negative": [
        "7",
        0
      ],
      "frame_rate": 24.0
    }
  },
  "9": {
    "class_type": "EmptyLTXVLatentVideo",
    "inputs": {
      "width": 256,
      "height": 448,
      "length": 121,
      "batch_size": 1
    }
  },
  "10": {
    "class_type": "LTXVEmptyLatentAudio",
    "inputs": {
      "frames_number": 121,
      "frame_rate": 24,
      "batch_size": 1,
      "audio_vae": [
        "3",
        0
      ]
    }
  },
  "11": {
    "class_type": "LTXVConcatAVLatent",
    "inputs": {
      "video_latent": [
        "9",
        0
      ],
      "audio_latent": [
        "10",
        0
      ]
    }
  },
  "12": {
    "class_type": "LTXVDualCFGGuider",
    "inputs": {
      "model": [
        "1",
        0
      ],
      "positive": [
        "8",
        0
      ],
      "negative": [
        "8",
        1
      ],
      "video_cfg": 1.0,
      "audio_cfg": 1.0
    }
  },
  "13": {
    "class_type": "RandomNoise",
    "inputs": {
      "noise_seed": 42
    }
  },
  "14": {
    "class_type": "KSamplerSelect",
    "inputs": {
      "sampler_name": "euler_ancestral"
    }
  },
  "15": {
    "class_type": "ManualSigmas",
    "inputs": {
      "sigmas": "1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0"
    }
  },
  "16": {
    "class_type": "SamplerCustomAdvanced",
    "inputs": {
      "noise": [
        "13",
        0
      ],
      "guider": [
        "12",
        0
      ],
      "sampler": [
        "14",
        0
      ],
      "sigmas": [
        "15",
        0
      ],
      "latent_image": [
        "11",
        0
      ]
    }
  },
  "17": {
    "class_type": "LTXVSeparateAVLatent",
    "inputs": {
      "av_latent": [
        "16",
        0
      ]
    }
  },
  "18": {
    "class_type": "LTXVLatentUpsampler",
    "inputs": {
      "samples": [
        "17",
        0
      ],
      "upscale_model": [
        "5",
        0
      ],
      "vae": [
        "2",
        0
      ]
    }
  },
  "19": {
    "class_type": "LTXVConcatAVLatent",
    "inputs": {
      "video_latent": [
        "18",
        0
      ],
      "audio_latent": [
        "17",
        1
      ]
    }
  },
  "21": {
    "class_type": "RandomNoise",
    "inputs": {
      "noise_seed": 42
    }
  },
  "23": {
    "class_type": "ManualSigmas",
    "inputs": {
      "sigmas": "0.85, 0.7250, 0.4219, 0.0"
    }
  },
  "24": {
    "class_type": "SamplerCustomAdvanced",
    "inputs": {
      "noise": [
        "21",
        0
      ],
      "guider": [
        "12",
        0
      ],
      "sampler": [
        "14",
        0
      ],
      "sigmas": [
        "23",
        0
      ],
      "latent_image": [
        "19",
        0
      ]
    }
  },
  "25": {
    "class_type": "LTXVSeparateAVLatent",
    "inputs": {
      "av_latent": [
        "24",
        0
      ]
    }
  },
  "26": {
    "class_type": "VAEDecodeTiled",
    "inputs": {
      "samples": [
        "25",
        0
      ],
      "vae": [
        "2",
        0
      ],
      "tile_size": 512,
      "overlap": 64,
      "temporal_size": 64,
      "temporal_overlap": 8
    }
  },
  "27": {
    "class_type": "LTXVAudioVAEDecode",
    "inputs": {
      "samples": [
        "25",
        1
      ],
      "audio_vae": [
        "3",
        0
      ]
    }
  },
  "28": {
    "class_type": "CreateVideo",
    "inputs": {
      "images": [
        "26",
        0
      ],
      "fps": 24.0,
      "audio": [
        "27",
        0
      ]
    }
  },
  "29": {
    "class_type": "SaveVideo",
    "inputs": {
      "video": [
        "28",
        0
      ],
      "filename_prefix": "video/LTX_vertical_test",
      "format": "auto",
      "codec": "auto"
    }
  }
} as unknown as Workflow;

/** GPU memory the graph asks for in practice (ComfyUI offloads the rest); used only to decide whether to try. */
export const LTX_NEEDED_MIB = 20_000;
export const LTX_FPS = 24;
export const LTX_MAX_SECONDS = 7;

/** LTX takes 8n+1 frames. */
export function ltxFrames(seconds: number): number {
  const s = Math.min(Math.max(seconds, 2), LTX_MAX_SECONDS);
  return 8 * Math.round((s * LTX_FPS) / 8) + 1;
}

export function buildLtxVideoWorkflow(input: { prompt: string; seconds: number; orientation: 'landscape' | 'portrait'; seed: number; filenamePrefix?: string }): Workflow {
  const wf = JSON.parse(JSON.stringify(LTX_T2V_API)) as Workflow;
  const frames = ltxFrames(input.seconds);
  const portrait = input.orientation === 'portrait';
  wf['6'].inputs.text = `${input.prompt}, smooth motion, cinematic lighting`;
  wf['9'].inputs.width = portrait ? 256 : 448;   // quarter size; the x2 latent upscaler brings it to 512x896 / 896x512
  wf['9'].inputs.height = portrait ? 448 : 256;
  wf['9'].inputs.length = frames;
  wf['10'].inputs.frames_number = frames;
  wf['13'].inputs.noise_seed = input.seed;
  wf['21'].inputs.noise_seed = input.seed;
  wf['29'].inputs.filename_prefix = input.filenamePrefix ?? `video/pandesh_scene_${input.seed}`;
  return wf;
}
